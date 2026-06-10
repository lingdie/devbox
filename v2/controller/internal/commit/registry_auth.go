package commit

import (
	"github.com/sealos-apps/devbox/v2/controller/internal/registryconfig"
)

// registerRegistryCredentials writes registry credentials to the nerdctl/docker config store.
// nerdctl login fails for HTTPS registries on port 443 when the registry omits the port in
// WWW-Authenticate (acArg host vs host:443 mismatch); storing credentials directly avoids that.
func registerRegistryCredentials(registryAddr, username, password string) error {
	return registryconfig.StoreCredentials(registryAddr, registryconfig.Credentials{
		Username: username,
		Password: password,
	})
}
