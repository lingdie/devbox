package registryconfig

import (
	"fmt"
	"strings"

	"github.com/containerd/nerdctl/v2/pkg/imgutil/dockerconfigresolver"
)

type Credentials struct {
	Username string
	Password string
}

type Config struct {
	Host        string
	Credentials Credentials
	Insecure    bool
}

func New(host, username, password string, insecure bool) Config {
	return Config{
		Host: strings.TrimSpace(host),
		Credentials: Credentials{
			Username: strings.TrimSpace(username),
			Password: password,
		},
		Insecure: insecure,
	}
}

func (c Config) ImageHost() string {
	host, err := NormalizeHost(c.Host)
	if err != nil {
		return strings.TrimSpace(c.Host)
	}
	return host
}

func NormalizeHost(host string) (string, error) {
	host = strings.TrimSpace(host)
	if host == "" {
		return "", nil
	}
	registryURL, err := dockerconfigresolver.Parse(host)
	if err != nil {
		return "", err
	}
	if registryURL.Port() == dockerconfigresolver.StandardHTTPSPort {
		return registryURL.Hostname(), nil
	}
	return registryURL.Host, nil
}

func StoreCredentials(host string, credentials Credentials) error {
	host = strings.TrimSpace(host)
	username := strings.TrimSpace(credentials.Username)
	if host == "" || username == "" {
		return nil
	}

	registryURL, err := dockerconfigresolver.Parse(host)
	if err != nil {
		return err
	}

	credStore, err := dockerconfigresolver.NewCredentialsStore("")
	if err != nil {
		return err
	}

	authConfig := &dockerconfigresolver.Credentials{
		Username: username,
		Password: credentials.Password,
	}
	if err := credStore.Store(registryURL, authConfig); err != nil {
		return fmt.Errorf("save registry credentials: %w", err)
	}

	// Match nerdctl login: also store without explicit :443 for default HTTPS port.
	if registryURL.Port() == dockerconfigresolver.StandardHTTPSPort {
		registryURL.Host = registryURL.Hostname()
		if err := credStore.Store(registryURL, authConfig); err != nil {
			return fmt.Errorf("save registry credentials (host without port): %w", err)
		}
	}

	return nil
}
