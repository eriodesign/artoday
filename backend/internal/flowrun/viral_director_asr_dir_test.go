package flowrun

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDirectorASRDir(t *testing.T) {
	const key = "ARTODAY_DIRECTOR_ASR_DIR"
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv(key, "")
	if err := os.Unsetenv(key); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(home, ".cache", "artoday-director")
	check := func(want string) {
		t.Helper()
		if got := directorASRDir(); got != want {
			t.Fatalf("directorASRDir() = %q, want %q", got, want)
		}
	}
	check("")
	if _, err := os.Lstat(dir); !os.IsNotExist(err) {
		t.Fatal("discovery should never create a cache")
	}

	write := func(name string, mode os.FileMode) {
		t.Helper()
		f := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(f), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(f, []byte("test"), mode); err != nil {
			t.Fatal(err)
		}
	}
	write("venv/bin/python", 0700)
	write("model/model.bin", 0600)
	write("model/config.json", 0600)
	write("model/tokenizer.json", 0600)
	check("") // A complete-looking but unverified install must not run.
	write(".ready", 0600)
	check(dir)
	t.Run("override", func(t *testing.T) {
		t.Setenv(key, "")
		check("")
		if directorASRSupports("Hello") {
			t.Fatal("an explicit opt-out enabled the automatic cache")
		}
		override := t.TempDir()
		t.Setenv(key, override)
		check(override)
	})
	t.Run("untrusted home", func(t *testing.T) {
		t.Setenv("HOME", ".")
		check("")
		t.Setenv("HOME", "")
		check("")
	})
	for _, path := range []string{"venv/bin/python", "model/model.bin", "model/config.json", "model/tokenizer.json", ".ready"} {
		f := filepath.Join(dir, path)
		if err := os.Rename(f, f+".old"); err != nil {
			t.Fatal(err)
		}
		check("")
		if err := os.Rename(f+".old", f); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Chmod(dir, 0777); err != nil {
		t.Fatal(err)
	}
	check("")
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	check(dir)
	if err := os.Rename(dir, dir+".other"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(dir+".other", dir); err != nil {
		t.Fatal(err)
	}
	check("")
}

func TestDirectorASRSupports(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("ARTODAY_DIRECTOR_ASR_DIR", dir)
	if !directorASRSupports("试戴这款假发") {
		t.Error("do not infer English-only from the install location")
	}
	if err := os.WriteFile(filepath.Join(dir, ".english-only"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{"Hello, look at this wig!", "There’s no glue. I took this to Coachella.", "A café costs $3.", "Click now 🔥", ""} {
		if !directorASRSupports(text) {
			t.Errorf("rejected %q", text)
		}
	}
	for _, text := range []string{"试戴这款假发", "Look 这里", "Здравствуйте", "こんにちは", "Hola mundo", "Esta es una peluca", "Je suis chez moi.", "Das ist gut.", "La mia borsa è rosa."} {
		if directorASRSupports(text) {
			t.Errorf("English-only cache accepted %q", text)
		}
	}
}
