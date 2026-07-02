package commit

import "time"

const (
	DefaultNamespace            = "k8s.io"
	DefaultContainerdAddress    = "unix:///var/run/containerd/containerd.sock"
	DefaultRuntime              = "io.containerd.runc.v2"
	DefaultNerdctlDataRoot      = "/var/lib/containerd"
	DefaultNerdctlHostsDir      = "/etc/containerd/certs.d"
	DefaultDevboxSnapshotter    = "devbox"
	DevboxStargzSnapshotter     = "stargz"
	DefaultNetworkMode          = "none"
	DefaultRemoveImageAsync     = true
	DefaultRemoveImageForce     = false
	DefaultRemoveContainerForce = false
	InsecureRegistry            = true
	PauseContainerDuringCommit  = false

	AnnotationKeyNamespace   = "namespace"
	AnnotationKeyImageName   = "image.name"
	AnnotationImageFromValue = "true"

	SnapshotLabelPrefix  = "containerd.io/snapshot/devbox-"
	ContainerLabelPrefix = "devbox.sealos.io/"
	ContentIDLabelKey    = SnapshotLabelPrefix + "content-id"
	RemoveContentIDkey   = SnapshotLabelPrefix + "remove-content-id"
	UnmountLVMLabelKey   = SnapshotLabelPrefix + "unmount-lvm"

	DefaultStargzPrefetchSize      = 10 * 1024 * 1024
	DefaultEstargzCompressionLevel = 9

	DefaultMaxRetries = 3
	DefaultRetryDelay = 5 * time.Second
	DefaultGcInterval = 20 * time.Minute
)
