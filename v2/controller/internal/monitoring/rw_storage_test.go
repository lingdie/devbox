package monitoring

import (
	"context"
	"testing"
	"time"

	"github.com/containerd/containerd/v2/core/snapshots"
	"github.com/sealos-apps/devbox/v2/controller/api/v1alpha2"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
)

func TestBuildRWStorageTargets(t *testing.T) {
	scheme := runtime.NewScheme()
	if err := v1alpha2.AddToScheme(scheme); err != nil {
		t.Fatalf("AddToScheme() error = %v", err)
	}

	reader := fake.NewClientBuilder().
		WithScheme(scheme).
		WithObjects(
			newDevboxTarget("owned", "node-a", v1alpha2.DevboxStateRunning),
			newDevboxTarget("other-node", "node-b", v1alpha2.DevboxStateRunning),
			newDevboxTarget("stopped", "node-a", v1alpha2.DevboxStateStopped),
			newDevboxWithoutRecord("missing-record"),
		).
		Build()

	targets, err := BuildRWStorageTargets(context.Background(), reader, "node-a")
	if err != nil {
		t.Fatalf("BuildRWStorageTargets() error = %v", err)
	}
	if len(targets) != 1 {
		t.Fatalf("BuildRWStorageTargets() got %d targets, want 1: %#v", len(targets), targets)
	}

	got := targets[0]
	if got.Namespace != "default" ||
		got.Devbox != "owned" ||
		got.ContentID != "content-owned" ||
		got.Node != "node-a" ||
		got.Snapshotter != "devbox" ||
		got.StorageLimit != "10Gi" {
		t.Fatalf("unexpected target: %#v", got)
	}
}

func TestBuildRWStorageTargetsFallsBackToEphemeralStorageLimit(t *testing.T) {
	scheme := runtime.NewScheme()
	if err := v1alpha2.AddToScheme(scheme); err != nil {
		t.Fatalf("AddToScheme() error = %v", err)
	}

	devbox := newDevboxTarget("fallback", "node-a", v1alpha2.DevboxStateRunning)
	devbox.Spec.StorageLimit = ""
	devbox.Spec.Resource = corev1.ResourceList{
		corev1.ResourceEphemeralStorage: resource.MustParse("8Gi"),
	}

	reader := fake.NewClientBuilder().WithScheme(scheme).WithObjects(devbox).Build()
	targets, err := BuildRWStorageTargets(context.Background(), reader, "node-a")
	if err != nil {
		t.Fatalf("BuildRWStorageTargets() error = %v", err)
	}
	if len(targets) != 1 {
		t.Fatalf("BuildRWStorageTargets() got %d targets, want 1", len(targets))
	}
	if targets[0].StorageLimit != "8Gi" {
		t.Fatalf("StorageLimit = %q, want 8Gi", targets[0].StorageLimit)
	}
}

func TestBuildRWStorageTargetsSkipsPendingPhaseBeforePodStarts(t *testing.T) {
	scheme := runtime.NewScheme()
	if err := v1alpha2.AddToScheme(scheme); err != nil {
		t.Fatalf("AddToScheme() error = %v", err)
	}

	devbox := newDevboxTarget("pending-pod", "node-a", v1alpha2.DevboxStateRunning)
	devbox.Status.Phase = v1alpha2.DevboxPhasePending

	reader := fake.NewClientBuilder().WithScheme(scheme).WithObjects(devbox).Build()
	targetSets, err := BuildRWStorageTargetSets(context.Background(), reader, "node-a")
	if err != nil {
		t.Fatalf("BuildRWStorageTargetSets() error = %v", err)
	}
	if len(targetSets.Collect) != 0 {
		t.Fatalf("Collect got %d targets, want 0: %#v", len(targetSets.Collect), targetSets.Collect)
	}
	if len(targetSets.Retain) != 1 {
		t.Fatalf("Retain got %d targets, want 1: %#v", len(targetSets.Retain), targetSets.Retain)
	}
	if targetSets.Retain[0].Devbox != "pending-pod" {
		t.Fatalf("Retain[0].Devbox = %q, want pending-pod", targetSets.Retain[0].Devbox)
	}
}

func TestBuildRWStorageTargetsSkipsNonRunningSpecBeforeStatusSync(t *testing.T) {
	scheme := runtime.NewScheme()
	if err := v1alpha2.AddToScheme(scheme); err != nil {
		t.Fatalf("AddToScheme() error = %v", err)
	}

	tests := []struct {
		name      string
		specState v1alpha2.DevboxState
	}{
		{name: "paused", specState: v1alpha2.DevboxStatePaused},
		{name: "stopped", specState: v1alpha2.DevboxStateStopped},
		{name: "shutdown", specState: v1alpha2.DevboxStateShutdown},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			devbox := newDevboxTarget(tt.name, "node-a", v1alpha2.DevboxStateRunning)
			devbox.Spec.State = tt.specState

			reader := fake.NewClientBuilder().WithScheme(scheme).WithObjects(devbox).Build()
			targetSets, err := BuildRWStorageTargetSets(context.Background(), reader, "node-a")
			if err != nil {
				t.Fatalf("BuildRWStorageTargetSets() error = %v", err)
			}
			if len(targetSets.Collect) != 0 {
				t.Fatalf("Collect got %d targets, want 0: %#v", len(targetSets.Collect), targetSets.Collect)
			}
			if len(targetSets.Retain) != 1 {
				t.Fatalf("Retain got %d targets, want 1: %#v", len(targetSets.Retain), targetSets.Retain)
			}
			if targetSets.Retain[0].Devbox != tt.name {
				t.Fatalf("Retain[0].Devbox = %q, want %q", targetSets.Retain[0].Devbox, tt.name)
			}
		})
	}
}

func TestRWStorageMetricKeyDoesNotIncludeContentID(t *testing.T) {
	first := RWStorageTarget{
		Namespace:   "default",
		Devbox:      "same-devbox",
		ContentID:   "content-a",
		Node:        "node-a",
		Snapshotter: "devbox",
	}
	second := first
	second.ContentID = "content-b"

	if first.MetricKey() != second.MetricKey() {
		t.Fatalf("MetricKey changed after ContentID changed: first=%#v second=%#v", first.MetricKey(), second.MetricKey())
	}
}

func TestBuildRWStorageTargetSetsRetainsStoppedWithoutCollecting(t *testing.T) {
	scheme := runtime.NewScheme()
	if err := v1alpha2.AddToScheme(scheme); err != nil {
		t.Fatalf("AddToScheme() error = %v", err)
	}

	reader := fake.NewClientBuilder().
		WithScheme(scheme).
		WithObjects(
			newDevboxTarget("running", "node-a", v1alpha2.DevboxStateRunning),
			newDevboxTarget("stopped", "node-a", v1alpha2.DevboxStateStopped),
			newDevboxTarget("other-node", "node-b", v1alpha2.DevboxStateStopped),
		).
		Build()

	targetSets, err := BuildRWStorageTargetSets(context.Background(), reader, "node-a")
	if err != nil {
		t.Fatalf("BuildRWStorageTargetSets() error = %v", err)
	}
	if len(targetSets.Collect) != 1 {
		t.Fatalf("Collect got %d targets, want 1: %#v", len(targetSets.Collect), targetSets.Collect)
	}
	if targetSets.Collect[0].Devbox != "running" {
		t.Fatalf("Collect[0].Devbox = %q, want running", targetSets.Collect[0].Devbox)
	}
	if len(targetSets.Retain) != 2 {
		t.Fatalf("Retain got %d targets, want 2: %#v", len(targetSets.Retain), targetSets.Retain)
	}

	gotStopped := false
	for _, target := range targetSets.Retain {
		if target.Devbox == "stopped" {
			gotStopped = true
		}
	}
	if !gotStopped {
		t.Fatalf("Retain did not include stopped target: %#v", targetSets.Retain)
	}
}

func TestCollectOnceRetainsStoppedSampleWithoutSnapshotUsage(t *testing.T) {
	scheme := runtime.NewScheme()
	if err := v1alpha2.AddToScheme(scheme); err != nil {
		t.Fatalf("AddToScheme() error = %v", err)
	}

	stopped := newDevboxTarget("stopped", "node-a", v1alpha2.DevboxStateStopped)
	reader := fake.NewClientBuilder().WithScheme(scheme).WithObjects(stopped).Build()
	recorder := newFakeRWStorageMetricsRecorder()
	factoryCalls := 0
	collector := RWStorageCollector{
		Client:   reader,
		NodeName: "node-a",
		SnapshotServiceFactory: func(string) SnapshotService {
			factoryCalls++
			return fakeSnapshotService{}
		},
		Recorder:       recorder,
		CollectTimeout: time.Second,
	}

	collector.collectOnce(context.Background())

	if factoryCalls != 0 {
		t.Fatalf("SnapshotServiceFactory called %d times, want 0", factoryCalls)
	}
	if len(recorder.samples) != 0 {
		t.Fatalf("RecordSample called for stopped target: %#v", recorder.samples)
	}
	key := targetKey("stopped")
	active, ok := recorder.active[key]
	if !ok {
		t.Fatalf("RecordTargetActive not called for stopped target")
	}
	if active {
		t.Fatalf("RecordTargetActive = true, want false for stopped target")
	}
	if _, ok := recorder.retained[key]; !ok {
		t.Fatalf("DeleteUnretained retain keys did not include stopped target")
	}
}

func TestCollectOnceSkipsNonRunningSpecWithoutSnapshotUsageOrError(t *testing.T) {
	scheme := runtime.NewScheme()
	if err := v1alpha2.AddToScheme(scheme); err != nil {
		t.Fatalf("AddToScheme() error = %v", err)
	}

	tests := []struct {
		name      string
		specState v1alpha2.DevboxState
	}{
		{name: "paused", specState: v1alpha2.DevboxStatePaused},
		{name: "stopped", specState: v1alpha2.DevboxStateStopped},
		{name: "shutdown", specState: v1alpha2.DevboxStateShutdown},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			devbox := newDevboxTarget(tt.name, "node-a", v1alpha2.DevboxStateRunning)
			devbox.Spec.State = tt.specState
			reader := fake.NewClientBuilder().WithScheme(scheme).WithObjects(devbox).Build()
			recorder := newFakeRWStorageMetricsRecorder()
			factoryCalls := 0
			collector := RWStorageCollector{
				Client:   reader,
				NodeName: "node-a",
				SnapshotServiceFactory: func(string) SnapshotService {
					factoryCalls++
					return fakeSnapshotService{}
				},
				Recorder:       recorder,
				CollectTimeout: time.Second,
			}

			collector.collectOnce(context.Background())

			if factoryCalls != 0 {
				t.Fatalf("SnapshotServiceFactory called %d times, want 0", factoryCalls)
			}
			if len(recorder.samples) != 0 {
				t.Fatalf("RecordSample called for non-running target: %#v", recorder.samples)
			}
			if len(recorder.errors) != 0 {
				t.Fatalf("RecordCollectError called for non-running target: %#v", recorder.errors)
			}
			key := targetKey(tt.name)
			active, ok := recorder.active[key]
			if !ok {
				t.Fatalf("RecordTargetActive not called for non-running target")
			}
			if active {
				t.Fatalf("RecordTargetActive = true, want false for non-running target")
			}
			if _, ok := recorder.retained[key]; !ok {
				t.Fatalf("DeleteUnretained retain keys did not include non-running target")
			}
		})
	}
}

func TestCollectOnceSkipsPendingPhaseWithoutSnapshotUsageOrError(t *testing.T) {
	scheme := runtime.NewScheme()
	if err := v1alpha2.AddToScheme(scheme); err != nil {
		t.Fatalf("AddToScheme() error = %v", err)
	}

	devbox := newDevboxTarget("pending-pod", "node-a", v1alpha2.DevboxStateRunning)
	devbox.Status.Phase = v1alpha2.DevboxPhasePending
	reader := fake.NewClientBuilder().WithScheme(scheme).WithObjects(devbox).Build()
	recorder := newFakeRWStorageMetricsRecorder()
	factoryCalls := 0
	collector := RWStorageCollector{
		Client:   reader,
		NodeName: "node-a",
		SnapshotServiceFactory: func(string) SnapshotService {
			factoryCalls++
			return fakeSnapshotService{}
		},
		Recorder:       recorder,
		CollectTimeout: time.Second,
	}

	collector.collectOnce(context.Background())

	if factoryCalls != 0 {
		t.Fatalf("SnapshotServiceFactory called %d times, want 0", factoryCalls)
	}
	if len(recorder.samples) != 0 {
		t.Fatalf("RecordSample called for pending phase target: %#v", recorder.samples)
	}
	if len(recorder.errors) != 0 {
		t.Fatalf("RecordCollectError called for pending phase target: %#v", recorder.errors)
	}
	key := targetKey("pending-pod")
	active, ok := recorder.active[key]
	if !ok {
		t.Fatalf("RecordTargetActive not called for pending phase target")
	}
	if active {
		t.Fatalf("RecordTargetActive = true, want false for pending phase target")
	}
	if _, ok := recorder.retained[key]; !ok {
		t.Fatalf("DeleteUnretained retain keys did not include pending phase target")
	}
}

func TestCollectOnceMarksMissingSnapshotInactive(t *testing.T) {
	scheme := runtime.NewScheme()
	if err := v1alpha2.AddToScheme(scheme); err != nil {
		t.Fatalf("AddToScheme() error = %v", err)
	}

	devbox := newDevboxTarget("missing-snapshot", "node-a", v1alpha2.DevboxStateRunning)
	reader := fake.NewClientBuilder().WithScheme(scheme).WithObjects(devbox).Build()
	recorder := newFakeRWStorageMetricsRecorder()
	collector := RWStorageCollector{
		Client:   reader,
		NodeName: "node-a",
		SnapshotServiceFactory: func(string) SnapshotService {
			return fakeSnapshotService{}
		},
		Recorder:       recorder,
		CollectTimeout: time.Second,
	}

	collector.collectOnce(context.Background())

	if len(recorder.samples) != 0 {
		t.Fatalf("RecordSample called for missing snapshot: %#v", recorder.samples)
	}
	if len(recorder.errors) != 1 || recorder.errors[0] != "snapshot_not_found" {
		t.Fatalf("RecordCollectError = %#v, want [snapshot_not_found]", recorder.errors)
	}
	key := targetKey("missing-snapshot")
	active, ok := recorder.active[key]
	if !ok {
		t.Fatalf("RecordTargetActive not called for missing snapshot")
	}
	if active {
		t.Fatalf("RecordTargetActive = true, want false for missing snapshot")
	}
	if _, ok := recorder.retained[key]; !ok {
		t.Fatalf("DeleteUnretained retain keys did not include missing snapshot target")
	}
}

func TestFindSnapshotByContentID(t *testing.T) {
	service := fakeSnapshotService{
		infos: []snapshots.Info{
			{
				Name:   "unrelated",
				Labels: map[string]string{rwStorageContentIDLabel: "content-other"},
			},
			{
				Name:   "target-snapshot",
				Labels: map[string]string{rwStorageContentIDLabel: "content-a"},
			},
		},
	}

	name, err := findSnapshotByContentID(context.Background(), service, "content-a")
	if err != nil {
		t.Fatalf("findSnapshotByContentID() error = %v", err)
	}
	if name != "target-snapshot" {
		t.Fatalf("findSnapshotByContentID() = %q, want target-snapshot", name)
	}
}

func TestParseStorageLimitBytes(t *testing.T) {
	tests := []struct {
		name    string
		input   string
		want    int64
		wantErr bool
	}{
		{name: "empty", input: "", want: 0},
		{name: "gi", input: "10Gi", want: 10 * 1024 * 1024 * 1024},
		{name: "invalid", input: "not-a-size", wantErr: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := parseStorageLimitBytes(tt.input)
			if (err != nil) != tt.wantErr {
				t.Fatalf("parseStorageLimitBytes() error = %v, wantErr %v", err, tt.wantErr)
			}
			if got != tt.want {
				t.Fatalf("parseStorageLimitBytes() = %d, want %d", got, tt.want)
			}
		})
	}
}

type fakeSnapshotService struct {
	infos []snapshots.Info
}

func (f fakeSnapshotService) Walk(
	ctx context.Context,
	fn snapshots.WalkFunc,
	_ ...string,
) error {
	for _, info := range f.infos {
		if err := fn(ctx, info); err != nil {
			return err
		}
	}
	return nil
}

func (f fakeSnapshotService) Usage(context.Context, string) (snapshots.Usage, error) {
	return snapshots.Usage{Size: 42}, nil
}

type fakeRWStorageMetricsRecorder struct {
	samples  []RWStorageTarget
	active   map[RWStorageMetricKey]bool
	retained map[RWStorageMetricKey]struct{}
	errors   []string
}

func newFakeRWStorageMetricsRecorder() *fakeRWStorageMetricsRecorder {
	return &fakeRWStorageMetricsRecorder{
		active:   make(map[RWStorageMetricKey]bool),
		retained: make(map[RWStorageMetricKey]struct{}),
	}
}

func (f *fakeRWStorageMetricsRecorder) RecordSample(
	target RWStorageTarget,
	_ int64,
	_ int64,
	_ time.Time,
) {
	f.samples = append(f.samples, target)
}

func (f *fakeRWStorageMetricsRecorder) RecordTargetActive(
	target RWStorageTarget,
	active bool,
) {
	f.active[target.MetricKey()] = active
}

func (f *fakeRWStorageMetricsRecorder) RecordCollectError(_, reason string) {
	f.errors = append(f.errors, reason)
}

func (f *fakeRWStorageMetricsRecorder) DeleteUnretained(
	retainKeys map[RWStorageMetricKey]struct{},
) {
	f.retained = retainKeys
}

func newDevboxTarget(
	name string,
	node string,
	state v1alpha2.DevboxState,
) *v1alpha2.Devbox {
	contentID := "content-" + name
	return &v1alpha2.Devbox{
		ObjectMeta: metav1.ObjectMeta{
			Name:      name,
			Namespace: "default",
		},
		Spec: v1alpha2.DevboxSpec{
			State:        state,
			StorageLimit: "10Gi",
		},
		Status: v1alpha2.DevboxStatus{
			State:     state,
			Phase:     devboxPhaseForState(state),
			ContentID: contentID,
			CommitRecords: v1alpha2.CommitRecordMap{
				contentID: {
					Node:        node,
					Snapshotter: "devbox",
				},
			},
		},
	}
}

func devboxPhaseForState(state v1alpha2.DevboxState) v1alpha2.DevboxPhase {
	switch state {
	case v1alpha2.DevboxStateRunning:
		return v1alpha2.DevboxPhaseRunning
	case v1alpha2.DevboxStatePaused:
		return v1alpha2.DevboxPhasePaused
	case v1alpha2.DevboxStateStopped:
		return v1alpha2.DevboxPhaseStopped
	case v1alpha2.DevboxStateShutdown:
		return v1alpha2.DevboxPhaseShutdown
	default:
		return ""
	}
}

func newDevboxWithoutRecord(name string) *v1alpha2.Devbox {
	return &v1alpha2.Devbox{
		ObjectMeta: metav1.ObjectMeta{
			Name:      name,
			Namespace: "default",
		},
		Spec: v1alpha2.DevboxSpec{
			State:        v1alpha2.DevboxStateRunning,
			StorageLimit: "10Gi",
		},
		Status: v1alpha2.DevboxStatus{
			State:     v1alpha2.DevboxStateRunning,
			ContentID: "missing-record",
		},
	}
}

func targetKey(name string) RWStorageMetricKey {
	return RWStorageMetricKey{
		Namespace:   "default",
		Devbox:      name,
		Node:        "node-a",
		Snapshotter: "devbox",
	}
}
