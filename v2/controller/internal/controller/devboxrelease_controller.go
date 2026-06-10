/*
Copyright 2024.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
*/

package controller

import (
	"context"
	"errors"
	"fmt"

	devboxv1alpha2 "github.com/sealos-apps/devbox/v2/controller/api/v1alpha2"
	"github.com/sealos-apps/devbox/v2/controller/internal/controller/utils/registry"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/util/retry"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/builder"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	"sigs.k8s.io/controller-runtime/pkg/event"
	"sigs.k8s.io/controller-runtime/pkg/handler"
	"sigs.k8s.io/controller-runtime/pkg/log"
	"sigs.k8s.io/controller-runtime/pkg/predicate"
	"sigs.k8s.io/controller-runtime/pkg/reconcile"
)

// DevboxreleaseReconciler reconciles a Devboxrelease object
type DevboxreleaseReconciler struct {
	client.Client
	registry.Registry
	Scheme *runtime.Scheme
}

// DevBoxReleaseReconciler is a compatibility alias that matches the latest
// Kubebuilder scaffold naming while preserving the existing business type.
type DevBoxReleaseReconciler = DevboxreleaseReconciler

// +kubebuilder:rbac:groups=devbox.sealos.io,resources=devboxreleases,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=devbox.sealos.io,resources=devboxreleases/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=devbox.sealos.io,resources=devboxreleases/finalizers,verbs=update
// +kubebuilder:rbac:groups=devbox.sealos.io,resources=devboxes,verbs=get;list;watch

func (r *DevboxreleaseReconciler) Reconcile(
	ctx context.Context,
	req ctrl.Request,
) (ctrl.Result, error) {
	logger := log.FromContext(ctx).WithValues("devboxRelease", req.NamespacedName)
	devboxRelease := &devboxv1alpha2.DevBoxRelease{}
	if err := r.Get(ctx, req.NamespacedName, devboxRelease); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err)
	}

	if !devboxRelease.DeletionTimestamp.IsZero() {
		return ctrl.Result{}, r.removeDevboxReleaseFinalizer(ctx, req.NamespacedName)
	}
	if err := r.ensureDevboxReleaseFinalizer(ctx, req.NamespacedName); err != nil {
		return ctrl.Result{}, err
	}

	logger.Info(
		"Reconciling DevBoxRelease",
		"devbox",
		devboxRelease.Spec.DevboxName,
		"version",
		devboxRelease.Spec.Version,
		"phase",
		devboxRelease.Status.Phase,
	)

	if isTerminalDevboxReleasePhase(devboxRelease.Status.Phase) {
		logger.Info(
			"DevBoxRelease is terminal, skipping release",
			"devbox",
			devboxRelease.Spec.DevboxName,
			"version",
			devboxRelease.Spec.Version,
			"phase",
			devboxRelease.Status.Phase,
		)
		return ctrl.Result{}, nil
	}

	devbox := &devboxv1alpha2.Devbox{}
	if err := r.Get(
		ctx,
		client.ObjectKey{Namespace: devboxRelease.Namespace, Name: devboxRelease.Spec.DevboxName},
		devbox,
	); err != nil {
		logger.Error(err, "Failed to get devbox", "devbox", devboxRelease.Spec.DevboxName)
		return ctrl.Result{}, err
	}

	if !isDevboxReleaseReady(devbox) {
		logger.Info(
			"Devbox is not stopped yet, waiting for devbox status event",
			"devbox",
			devboxRelease.Spec.DevboxName,
			"version",
			devboxRelease.Spec.Version,
			"specState",
			devbox.Spec.State,
			"statusState",
			devbox.Status.State,
		)
		return ctrl.Result{}, nil
	}

	if devboxRelease.Status.Phase == "" {
		if err := r.initializeReleaseStatus(ctx, devboxRelease, devbox); err != nil {
			logger.Error(err, "Failed to initialize release status")
			return ctrl.Result{}, err
		}
		return ctrl.Result{Requeue: true}, nil
	}

	if devboxRelease.Status.Phase == devboxv1alpha2.DevBoxReleasePhasePending {
		logger.Info(
			"Creating release tag",
			"devbox",
			devboxRelease.Spec.DevboxName,
			"devboxRelease",
			devboxRelease.Name,
			"version",
			devboxRelease.Spec.Version,
		)
		err := r.Release(ctx, devboxRelease)
		if err != nil && errors.Is(err, registry.ErrManifestNotFound) {
			logger.Error(err, "Source manifest not found")
			if updateErr := r.updateReleasePhase(
				ctx,
				client.ObjectKeyFromObject(devboxRelease),
				devboxv1alpha2.DevBoxReleasePhaseFailed,
			); updateErr != nil {
				return ctrl.Result{}, updateErr
			}
			return ctrl.Result{}, nil
		} else if err != nil {
			logger.Error(
				err,
				"Failed to create release tag",
				"devbox",
				devboxRelease.Spec.DevboxName,
				"devboxRelease",
				devboxRelease.Name,
				"version",
				devboxRelease.Spec.Version,
			)
			_ = r.updateReleasePhase(
				ctx,
				client.ObjectKeyFromObject(devboxRelease),
				devboxv1alpha2.DevBoxReleasePhaseFailed,
			)
			return ctrl.Result{}, err
		}
		logger.Info(
			"Release tag created",
			"devbox",
			devboxRelease.Spec.DevboxName,
			"devboxRelease",
			devboxRelease.Name,
			"version",
			devboxRelease.Spec.Version,
		)
		if err := r.updateReleasePhase(
			ctx,
			client.ObjectKeyFromObject(devboxRelease),
			devboxv1alpha2.DevBoxReleasePhaseSuccess,
		); err != nil {
			logger.Error(
				err,
				"Failed to update status",
				"devbox",
				devboxRelease.Spec.DevboxName,
				"devboxRelease",
				devboxRelease.Name,
				"version",
				devboxRelease.Spec.Version,
			)
			return ctrl.Result{}, err
		}
		if devboxRelease.Spec.StartDevboxAfterRelease {
			if err := r.startDevboxAfterRelease(ctx, devboxRelease); err != nil {
				logger.Error(
					err,
					"Failed to update devbox",
					"devbox",
					devboxRelease.Spec.DevboxName,
					"devboxRelease",
					devboxRelease.Name,
					"version",
					devboxRelease.Spec.Version,
				)
				return ctrl.Result{}, err
			}
		}
	}
	logger.Info(
		"Reconciliation complete",
		"devbox",
		devboxRelease.Spec.DevboxName,
		"devboxRelease",
		devboxRelease.Name,
		"version",
		devboxRelease.Spec.Version,
	)
	return ctrl.Result{}, nil
}

func (r *DevboxreleaseReconciler) ensureDevboxReleaseFinalizer(
	ctx context.Context,
	key client.ObjectKey,
) error {
	return retry.RetryOnConflict(retry.DefaultRetry, func() error {
		latestRelease := &devboxv1alpha2.DevBoxRelease{}
		if err := r.Get(ctx, key, latestRelease); err != nil {
			return err
		}
		if controllerutil.AddFinalizer(latestRelease, devboxv1alpha2.FinalizerName) {
			return r.Update(ctx, latestRelease)
		}
		return nil
	})
}

func (r *DevboxreleaseReconciler) removeDevboxReleaseFinalizer(
	ctx context.Context,
	key client.ObjectKey,
) error {
	return retry.RetryOnConflict(retry.DefaultRetry, func() error {
		latestRelease := &devboxv1alpha2.DevBoxRelease{}
		if err := r.Get(ctx, key, latestRelease); err != nil {
			return client.IgnoreNotFound(err)
		}
		if controllerutil.RemoveFinalizer(latestRelease, devboxv1alpha2.FinalizerName) {
			return r.Update(ctx, latestRelease)
		}
		return nil
	})
}

func (r *DevboxreleaseReconciler) initializeReleaseStatus(
	ctx context.Context,
	devboxRelease *devboxv1alpha2.DevBoxRelease,
	devbox *devboxv1alpha2.Devbox,
) error {
	sourceImage, err := releaseSourceImage(devbox)
	if err != nil {
		_ = r.updateReleasePhase(
			ctx,
			client.ObjectKeyFromObject(devboxRelease),
			devboxv1alpha2.DevBoxReleasePhaseFailed,
		)
		return err
	}
	targetImage := r.TargetImage(
		devboxRelease.Namespace,
		devboxRelease.Spec.DevboxName,
		devboxRelease.Spec.Version,
	)

	return retry.RetryOnConflict(retry.DefaultRetry, func() error {
		latestRelease := &devboxv1alpha2.DevBoxRelease{}
		if err := r.Get(ctx, client.ObjectKeyFromObject(devboxRelease), latestRelease); err != nil {
			return err
		}
		latestRelease.Status.Phase = devboxv1alpha2.DevBoxReleasePhasePending
		latestRelease.Status.OriginalDevboxState = devbox.Spec.State
		latestRelease.Status.SourceImage = sourceImage
		latestRelease.Status.TargetImage = targetImage
		return r.Status().Update(ctx, latestRelease)
	})
}

func releaseSourceImage(devbox *devboxv1alpha2.Devbox) (string, error) {
	if devbox == nil {
		return "", fmt.Errorf("devbox is nil")
	}
	if devbox.Status.ContentID == "" {
		return "", fmt.Errorf("devbox contentID is empty")
	}
	if devbox.Status.CommitRecords == nil {
		return "", fmt.Errorf("devbox commit records are empty")
	}
	record := devbox.Status.CommitRecords[devbox.Status.ContentID]
	if record == nil {
		return "", fmt.Errorf("commit record for contentID %s is missing", devbox.Status.ContentID)
	}
	if record.BaseImage == "" {
		return "", fmt.Errorf("source image for contentID %s is empty", devbox.Status.ContentID)
	}
	return record.BaseImage, nil
}

func (r *DevboxreleaseReconciler) updateReleasePhase(
	ctx context.Context,
	key client.ObjectKey,
	phase devboxv1alpha2.DevBoxReleasePhase,
) error {
	return retry.RetryOnConflict(retry.DefaultRetry, func() error {
		latestRelease := &devboxv1alpha2.DevBoxRelease{}
		if err := r.Get(ctx, key, latestRelease); err != nil {
			return err
		}
		latestRelease.Status.Phase = phase
		return r.Status().Update(ctx, latestRelease)
	})
}

func (r *DevboxreleaseReconciler) startDevboxAfterRelease(
	ctx context.Context,
	devboxRelease *devboxv1alpha2.DevBoxRelease,
) error {
	return retry.RetryOnConflict(retry.DefaultRetry, func() error {
		devbox := &devboxv1alpha2.Devbox{}
		if err := r.Get(
			ctx,
			client.ObjectKey{
				Namespace: devboxRelease.Namespace,
				Name:      devboxRelease.Spec.DevboxName,
			},
			devbox,
		); err != nil {
			return err
		}
		devbox.Spec.State = devboxv1alpha2.DevboxStateRunning
		return r.Update(ctx, devbox)
	})
}

func isDevboxReleaseReady(devbox *devboxv1alpha2.Devbox) bool {
	if devbox == nil {
		return false
	}
	return devbox.Status.State == devboxv1alpha2.DevboxStateStopped ||
		devbox.Status.State == devboxv1alpha2.DevboxStateShutdown
}

func isTerminalDevboxReleasePhase(phase devboxv1alpha2.DevBoxReleasePhase) bool {
	return phase == devboxv1alpha2.DevBoxReleasePhaseSuccess ||
		phase == devboxv1alpha2.DevBoxReleasePhaseFailed
}

func devboxReleaseNeedsDevboxEvent(devboxRelease devboxv1alpha2.DevBoxRelease) bool {
	return devboxRelease.DeletionTimestamp.IsZero() &&
		!isTerminalDevboxReleasePhase(devboxRelease.Status.Phase)
}

func devboxReleaseReferencesDevbox(
	devboxRelease devboxv1alpha2.DevBoxRelease,
	devbox *devboxv1alpha2.Devbox,
) bool {
	return devboxRelease.Namespace == devbox.Namespace &&
		devboxRelease.Spec.DevboxName == devbox.Name
}

func (r *DevboxreleaseReconciler) mapDevboxToPendingReleases(
	ctx context.Context,
	obj client.Object,
) []reconcile.Request {
	devbox, ok := obj.(*devboxv1alpha2.Devbox)
	if !ok || devbox == nil {
		return nil
	}

	releaseList := &devboxv1alpha2.DevBoxReleaseList{}
	if err := r.List(ctx, releaseList, client.InNamespace(devbox.Namespace)); err != nil {
		log.FromContext(ctx).Error(
			err,
			"Failed to list DevBoxRelease objects for Devbox event",
			"devbox",
			types.NamespacedName{Namespace: devbox.Namespace, Name: devbox.Name},
		)
		return nil
	}

	requests := make([]reconcile.Request, 0)
	for _, release := range releaseList.Items {
		if !devboxReleaseNeedsDevboxEvent(release) ||
			!devboxReleaseReferencesDevbox(release, devbox) {
			continue
		}
		requests = append(requests, reconcile.Request{
			NamespacedName: client.ObjectKey{
				Namespace: release.Namespace,
				Name:      release.Name,
			},
		})
	}
	return requests
}

func devboxReleaseRelevantDevboxUpdate(e event.UpdateEvent) bool {
	if e.ObjectOld == nil || e.ObjectNew == nil {
		return false
	}
	oldDevbox, oldOk := e.ObjectOld.(*devboxv1alpha2.Devbox)
	newDevbox, newOk := e.ObjectNew.(*devboxv1alpha2.Devbox)
	if !oldOk || !newOk {
		return false
	}
	return oldDevbox.Spec.State != newDevbox.Spec.State ||
		oldDevbox.Status.State != newDevbox.Status.State ||
		oldDevbox.Status.ContentID != newDevbox.Status.ContentID
}

func (r *DevboxreleaseReconciler) Release(
	ctx context.Context,
	devboxRelease *devboxv1alpha2.DevBoxRelease,
) error {
	logger := log.FromContext(ctx)
	if err := r.ReTag(
		devboxRelease.Status.SourceImage,
		devboxRelease.Status.TargetImage,
	); err != nil {
		logger.Error(
			err,
			"Failed to re-tag image",
			"devbox",
			devboxRelease.Spec.DevboxName,
			"devboxRelease",
			devboxRelease.Name,
			"version",
			devboxRelease.Spec.Version,
		)
		return err
	}
	logger.Info(
		"Image re-tagged",
		"devbox",
		devboxRelease.Spec.DevboxName,
		"devboxRelease",
		devboxRelease.Name,
		"version",
		devboxRelease.Spec.Version,
	)
	return nil
}

// SetupWithManager sets up the controller with the Manager.
func (r *DevboxreleaseReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		For(&devboxv1alpha2.DevBoxRelease{}).
		Watches(
			&devboxv1alpha2.Devbox{},
			handler.EnqueueRequestsFromMapFunc(r.mapDevboxToPendingReleases),
			builder.WithPredicates(predicate.Funcs{
				UpdateFunc: devboxReleaseRelevantDevboxUpdate,
			}),
		).
		Named("devboxrelease").
		Complete(r)
}
