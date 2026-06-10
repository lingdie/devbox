package registryconfig

import "testing"

func TestNormalizeHost(t *testing.T) {
	tests := []struct {
		name string
		host string
		want string
	}{
		{
			name: "plain host",
			host: "registry.example.com",
			want: "registry.example.com",
		},
		{
			name: "https default port",
			host: "https://registry.example.com:443",
			want: "registry.example.com",
		},
		{
			name: "custom port",
			host: "registry.example.com:5000",
			want: "registry.example.com:5000",
		},
		{
			name: "trims whitespace",
			host: "  registry.example.com:5000  ",
			want: "registry.example.com:5000",
		},
		{
			name: "empty stays empty",
			host: "",
			want: "",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := NormalizeHost(tt.host)
			if err != nil {
				t.Fatalf("NormalizeHost() error = %v", err)
			}
			if got != tt.want {
				t.Fatalf("NormalizeHost() = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestConfigImageHostFallsBackToTrimmedHostOnParseError(t *testing.T) {
	cfg := New("ftp://registry.example.com", "", "", false)
	if got := cfg.ImageHost(); got != "ftp://registry.example.com" {
		t.Fatalf("ImageHost() = %q, want trimmed original host", got)
	}
}
