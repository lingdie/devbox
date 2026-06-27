{{- define "devbox-v2.image" -}}
{{- printf "%s:%s" .repository .tag -}}
{{- end -}}

{{- define "devbox-v2.controllerImage" -}}
{{- include "devbox-v2.image" .Values.controller.image -}}
{{- end -}}

{{- define "devbox-v2.frontendImage" -}}
{{- include "devbox-v2.image" .Values.frontend.image -}}
{{- end -}}

{{- define "devbox-v2.initImage" -}}
{{- include "devbox-v2.image" .Values.frontend.initImage -}}
{{- end -}}

{{- define "devbox-v2.frontendHost" -}}
{{- printf "%s.%s" (default "devbox" .Values.ingress.hostPrefix) .Values.cloudDomain -}}
{{- end -}}

{{- define "devbox-v2.scheme" -}}
{{- if eq (toString .Values.disableHttps) "true" -}}http{{- else -}}https{{- end -}}
{{- end -}}

{{- define "devbox-v2.externalPort" -}}
{{- $scheme := include "devbox-v2.scheme" . -}}
{{- $port := toString .Values.cloudPort -}}
{{- if eq $scheme "http" -}}
{{- $port = toString .Values.httpPort -}}
{{- end -}}
{{- if or (and (eq $scheme "https") (or (eq $port "") (eq $port "443"))) (and (eq $scheme "http") (or (eq $port "") (eq $port "80"))) -}}
{{- "" -}}
{{- else -}}
{{- $port -}}
{{- end -}}
{{- end -}}

{{- define "devbox-v2.externalPortSuffix" -}}
{{- $port := include "devbox-v2.externalPort" . -}}
{{- if $port -}}:{{ $port }}{{- end -}}
{{- end -}}

{{- define "devbox-v2.rootExternalOrigin" -}}
{{- include "devbox-v2.scheme" . -}}://{{ .Values.cloudDomain }}{{ include "devbox-v2.externalPortSuffix" . }}
{{- end -}}

{{- define "devbox-v2.wildcardExternalOrigin" -}}
{{- include "devbox-v2.scheme" . -}}://*.{{ .Values.cloudDomain }}{{ include "devbox-v2.externalPortSuffix" . }}
{{- end -}}

{{- define "devbox-v2.frontendExternalURL" -}}
{{- include "devbox-v2.scheme" . -}}://{{ include "devbox-v2.frontendHost" . }}{{ include "devbox-v2.externalPortSuffix" . }}
{{- end -}}

{{- define "devbox-v2.externalURLWithChartScheme" -}}
{{- $root := index . 0 -}}
{{- $url := index . 1 | toString -}}
{{- $parsed := urlParse $url -}}
{{- if $parsed.scheme -}}
{{- $_ := set $parsed "scheme" (include "devbox-v2.scheme" $root) -}}
{{- urlJoin $parsed -}}
{{- else -}}
{{- $url -}}
{{- end -}}
{{- end -}}

{{- define "devbox-v2.registryConfigValue" -}}
{{- $key := index . 0 -}}
{{- $fallback := index . 1 -}}
{{- $value := index . 2 -}}
{{- if not $value -}}
{{- with (lookup "v1" "ConfigMap" "sealos-system" "registry-config") -}}
{{- $value = index .data $key | default "" -}}
{{- end -}}
{{- end -}}
{{- default $fallback $value -}}
{{- end -}}

{{- define "devbox-v2.registryAddr" -}}
{{- include "devbox-v2.registryConfigValue" (list "REGISTRY_ADDR" "sealos.hub:5000" .Values.registry.addr) -}}
{{- end -}}

{{- define "devbox-v2.registryUser" -}}
{{- include "devbox-v2.registryConfigValue" (list "ADMIN_USER" "" .Values.registry.user) -}}
{{- end -}}

{{- define "devbox-v2.registryPassword" -}}
{{- include "devbox-v2.registryConfigValue" (list "ADMIN_PASSWORD" "" .Values.registry.password) -}}
{{- end -}}

{{- define "devbox-v2.domainChallengeSecret" -}}
{{- default "" .Values.frontend.env.domainChallengeSecret -}}
{{- end -}}

{{- define "devbox-v2.frontendConfigData" -}}
config.yaml: |-
  addr: {{ .Values.frontend.config.addr }}
{{- end -}}

{{- define "devbox-v2.frontendRuntimeSecretData" -}}
REGISTRY_USER: {{ include "devbox-v2.registryUser" . | quote }}
REGISTRY_PASSWORD: {{ include "devbox-v2.registryPassword" . | quote }}
DEVBOX_DOMAIN_CHALLENGE_SECRET: {{ include "devbox-v2.domainChallengeSecret" . | quote }}
{{- end -}}

{{- define "devbox-v2.labels" -}}
app.kubernetes.io/managed-by: Helm
app.kubernetes.io/name: devbox
app.kubernetes.io/instance: {{ .Release.Name | quote }}
{{- end -}}
