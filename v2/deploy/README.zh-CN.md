# DevBox v2 Sealos 部署

`v2/deploy` 是 v2 唯一部署入口。

## 目录结构

- `Kubefile`：Sealos cluster image 构建入口。
- `install.sh`：cluster image 安装入口。
- `charts/devbox-v2`：umbrella Helm chart。
- `charts/devbox-v2/charts/server`：REST API 和 gateway reverse proxy 子 chart。
- `charts/devbox-v2/charts/httpgate`：HTTP 网关子 chart。
- `charts/devbox-v2/charts/sshgate`：SSH 网关子 chart。
- `scripts/sync-crds.sh`：同步 v2 controller CRD 到 chart。
- `scripts/migrate-controller-v1-to-v2.sh`：在安装 v2 chart 前执行允许停机、但不丢失工作区数据的 v1 Controller 迁移。

## 部署模型

主 chart 管理：

- controller manager
- commit worker
- RuntimeClass
- frontend
- frontend ingress 和 Sealos App CR

子 chart 管理：

- `server`：DevBox REST API 和 path-based gateway reverse proxy
- `httpgate`：host-based HTTP/gRPC 网关
- `sshgate`：SSH 网关

所有 workload 都部署到 Helm release namespace。默认 namespace 是 `devbox-system`。

Sealos App CR 固定在共享的 `app-system` namespace，即 `app-system/devbox`。

## Values

安装入口使用 app values 路径：

```text
/root/.sealos/cloud/values/apps/devbox-v2/devbox-v2-values.yaml
```

可以通过 `APP_VALUES_NAME` 覆盖 app values 目录名。为了兼容迁移，同目录下匹配 `devbox-v2-*-values.yaml` 的文件也会按稳定顺序加载。v1 的 `devbox-v1-values.yaml` 不会被加载。

Helm values 优先级是：

1. 安装固定的 `--set-string` 值，例如 `app.namespace=app-system`
2. 额外的 `HELM_OPTS`
3. `install.sh` 注入的 runtime values
4. `/root/.sealos/cloud/values/apps/devbox-v2` 下的 app values
5. global values 和 chart defaults

`install.sh` 现在把 app values 作为普通 Helm values 文件加载，不再反向解析 app values 合并 runtime 字段。runtime values 来自显式环境变量、Sealos 配置、已有 DevBox 资源、global values 和内置默认值，然后作为 Helm 参数注入。需要覆盖这些 runtime values 时使用环境变量或 `HELM_OPTS`；普通 chart 配置仍写在 app values 中。Sealos App namespace（`app-system`）和 frontend runtime namespace 这类安装固定值仍会最后传入。

`install.sh` 会注入 runtime values，包括：

- `cloudDomain`、`cloudPort`、`httpPort`、`disableHttps`、`certSecretName`
- `registry.addr`、`registry.user`、`registry.password`
- `platform.databaseUrl`、`platform.jwtSecret`、`platform.regionUid`
- `platform.tlsRejectUnauthorized`
- frontend 功能开关和资源默认值
- server SSH/gateway/默认 DevBox 配置
- sshgate host key seed

`platform.databaseProvider` 不会从 `platform.databaseUrl` 或平台状态推断。支持值只包含完整 provider 名称 `cockroachdb` 和 `postgresql`。Chart 默认值是 `cockroachdb`；元数据数据库是 PostgreSQL 时，通过 `DATABASE_PROVIDER=postgresql`、`databaseProvider=postgresql`、`HELM_OPTS='--set-string platform.databaseProvider=postgresql'` 或 app values 显式配置。

Chart 管理的配置和 Secret 数据会写入消费它的 workload pod template checksum，因此变更会自动滚动正确的 Pod。`devbox-frontend-config` 和 `devbox-frontend-runtime` 会滚动 `devbox-frontend`；server 子 chart 的 config 和自管理 JWT Secret 会滚动 `devbox-server`；httpgate 和 sshgate ConfigMap 会滚动各自 DaemonSet。当 `frontend.env.enableWebideFeature` 为 `"true"` 时，chart 会在 release namespace 创建 `devbox-startup` ConfigMap，并配置 controller 将该脚本同步到 DevBox runtime namespace。startup ConfigMap 数据会写入 controller pod template checksum，因此 startup 脚本变更会自动滚动更新 controller。startup 脚本会启动 SSH、安装 VS Code Web，并为在线 IDE 流程关闭 wget 证书校验。需要在线 IDE 时，请在用户 values 文件中显式开启该功能。

## 迁移行为

安装 `devbox-v2` 前，`install.sh` 会先检查线上 DevBox CRD 的存储版本。尚未安装
DevBox CRD 或已经使用 `v1alpha2` 的集群继续走普通安装流程；仍使用 `v1alpha1`
的集群会自动进入维护迁移：

1. 把两个 CRD、全部 DevBox/DevBoxRelease 对象和每个 DevBox 的原始期望状态备份到
   `/root/.sealos/cloud/backups/devbox-v1-to-v2/<timestamp>-<pid>`。
2. 缩容 v1 frontend；如果仍有 Pending DevBoxRelease 则拒绝升级；记录每个运行中
   DevBox 的当前 Pod 及其对应的 `Pending` commit。
3. 把所有运行中的 DevBox 切换为 `Stopped`，然后等待所记录的 commit 变为
   `Success`、`status.state.running` 清空、Pod 消失，并确认 Registry 已可读取该镜像
   manifest。历史上的成功 commit 不能满足该检查。默认 30 分钟内无法证明内容已
   持久化时，迁移会停止，不会冒险继续。
4. 缩容 v1 Controller，在临时同时提供两个 CRD API 版本的窗口中把存储版本切到
   `v1alpha2`。
5. 逐个重写 DevBox：原来 Running 的对象使用已验证的停机 commit，原来已经停机的
   对象按时间取最新成功的 v1 commit，作为 v2 初始镜像；
   `resource.ephemeral-storage` 复制到 `storageLimit`，并恢复原来的
   Running/Stopped/Shutdown 期望状态。v1 `runtimeClassName` 为空时补迁移默认值
   （默认 `devbox-runtime`）；已经移除的 v1 `squash` 和原 RuntimeClass 写入迁移注解
   供审计。在移除旧 API 版本前，同时把 Service、Secret、ConfigMap、PVC、Ingress、
   证书、执行用 RBAC/Job 和 DevBoxRelease 上匹配 UID 的 ownerReference 改为
   `v1alpha2`。
6. 每个对象 patch 后立即校验 resource、完整 config 子树（包括 env、ports、volumes、
   volumeMounts）、network 和调度字段与 patch 前完全一致；任何保留字段变化都会在
   安装最终 CRD 前终止迁移。
7. 转换 DevBoxRelease 字段，把两个 CRD 的 `status.storedVersions` 收敛为
   `v1alpha2`，应用最终严格 v2 CRD，刷新并等待 status 收敛，卸载 Helm 管理的 v1
   release，并在安装 v2 chart 前显式删除任何残留的 v1 Controller Deployment。
   非 Helm 安装会直接删除旧 Controller 和 frontend workload。

临时 CRD bridge 写入前发生错误时，脚本会自动恢复 v1 Deployment 副本数和 DevBox
原始状态。bridge 写入后不要重启 v1；修复报错后使用日志给出的备份目录续跑：

```bash
DEVBOX_V1_MIGRATION_RESUME_DIR=/root/.sealos/cloud/backups/devbox-v1-to-v2/<backup> \
  bash install.sh
```

可用 `DEVBOX_V1_MIGRATION_TIMEOUT_SECONDS` 覆盖停机和 commit 等待时间，使用
`DEVBOX_V1_MIGRATION_CRD_TIMEOUT_SECONDS` 覆盖最终 CRD 状态收敛等待时间，用
`DEVBOX_V1_MIGRATION_BACKUP_ROOT` 覆盖备份根目录；通过
`DEVBOX_V1_MIGRATION_RUNTIME_CLASS_NAME` 指定原字段为空时写入的 v2 RuntimeClass。
该值还会依次回退到 `DEVBOX_RUNTIME_CLASS_NAME` 和 `devbox-runtime`；v2 chart 使用自定义
RuntimeClass 时应显式设置。确认所有迁移后的 DevBox 都能在 v2 成功启动前，不要删除
完成备份：完整 v1 commitHistory 位于 JSON 备份中，`stop-commit-baselines.tsv` 记录
精确的停机 commit，`migrated-devboxes.tsv` 记录源/提交镜像、存储、v1 squash 和迁移
前后 RuntimeClass。v1 使用非默认 Helm release 时，恢复阶段可通过
`DEVBOX_V1_RELEASE_NAME` 和 `DEVBOX_V1_RELEASE_NAMESPACE` 指定。

安装器还会保留重要旧值并移除旧 v2 分散部署：

- 保留 `devbox-frontend-runtime/DEVBOX_DOMAIN_CHALLENGE_SECRET`
- 保留 `devbox-server-jwt-key/jwt-signing.key`
- 保留 `devbox-server-config/config.yaml` 里的关键字段
- 保留 `sshgate/SSH_HOST_KEY_SEED`
- 卸载旧 `devbox-v2-frontend`、`httpgate`、`sshgate` Helm release
- 删除旧 `devbox-server` namespace 下可重建资源
- 删除旧 `devbox-frontend` namespace

controller CRD 会在 Helm install 前完成迁移或应用。controller 资源名和 RuntimeClass 名保持 v2 兼容。

## 本地验证

```bash
helm lint v2/deploy/charts/devbox-v2
helm template devbox-v2 v2/deploy/charts/devbox-v2 -n devbox-system --include-crds >/tmp/devbox-v2-rendered.yaml
bash v2/deploy/scripts/test-migrate-controller-v1-to-v2.sh
python3 /Users/cuisongliu/.codex/skills/sealos-apps-audit/scripts/audit_sealos_apps.py \
  /Users/cuisongliu/Workspaces/go/src/github.com/sealos-apps/devbox \
  --deploy-dir v2/deploy \
  --app-type app
```

## 打包流程

1. 构建并发布 v2 runtime images 的 amd64/arm64 版本。
2. 更新 `charts/devbox-v2/values.yaml` 中的镜像仓库和 tag。
3. 执行 `./scripts/sync-crds.sh`。
4. 执行 `sealos registry save --registry-dir=registry --arch <arch> .`。
5. 构建 `Kubefile`，产出最终 `devbox-v2-cluster` 镜像。
