package main

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"strconv"
	"strings"
	"testing"
)

// The server must have no way to touch a disk or call out. bannedText is the
// plain search the project rules ask for. The two lists after it close the
// ways round a text search, such as importing os under another name.
var bannedText = []string{"os.Open", "os.Create", "os.WriteFile", "http.Dir", "ioutil"}

var allowedImports = map[string]bool{
	"bytes": true, "context": true, "crypto/sha256": true, "embed": true,
	"encoding/hex": true, "encoding/json": true, "errors": true, "flag": true,
	"fmt": true, "io": true, "io/fs": true, "log/slog": true, "net": true,
	"net/http": true, "os": true, "os/signal": true, "path": true,
	"runtime/debug": true, "strconv": true, "strings": true, "sync": true,
	"syscall": true, "time": true,
}

// allowedUses names everything the server may take from the packages that
// could reach a disk or another host.
var allowedUses = map[string]map[string]bool{
	"os":            {"Args": true, "Exit": true, "Stdout": true, "Stderr": true, "Interrupt": true},
	"syscall":       {"SIGTERM": true, "RawConn": true, "SetsockoptInt": true, "SOL_SOCKET": true, "SO_RCVBUF": true, "SO_SNDBUF": true},
	"runtime/debug": {"SetMemoryLimit": true},
	"net":           {"ListenConfig": true, "Listener": true, "Conn": true, "TCPConn": true, "ErrClosed": true, "SplitHostPort": true, "JoinHostPort": true},
	"net/http": {
		"CanonicalHeaderKey": true, "Client": true, "ErrUseLastResponse": true, "Handler": true,
		"HandlerFunc": true, "MethodGet": true, "MethodHead": true, "NewResponseController": true,
		"Protocols": true, "Request": true, "ResponseWriter": true, "Server": true, "StatusBadRequest": true,
		"StatusMethodNotAllowed": true, "StatusNotFound": true, "StatusNotModified": true, "StatusOK": true,
		"StatusText": true, "Transport": true,
	},
}

func sourceProblems(name, source string) []string {
	var problems []string
	for _, banned := range bannedText {
		if strings.Contains(source, banned) {
			problems = append(problems, name+" uses "+banned)
		}
	}
	parsed, err := parser.ParseFile(token.NewFileSet(), name, source, 0)
	if err != nil {
		return append(problems, err.Error())
	}
	for _, spec := range parsed.Imports {
		imported, _ := strconv.Unquote(spec.Path.Value)
		if !allowedImports[imported] {
			problems = append(problems, name+" imports "+imported)
		}
		if spec.Name != nil {
			problems = append(problems, name+" renames the import "+imported)
		}
	}
	ast.Inspect(parsed, func(node ast.Node) bool {
		selector, ok := node.(*ast.SelectorExpr)
		if !ok {
			return true
		}
		from, ok := selector.X.(*ast.Ident)
		if !ok {
			return true
		}
		for imported, allowed := range allowedUses {
			short := imported[strings.LastIndex(imported, "/")+1:]
			if from.Name == short && !allowed[selector.Sel.Name] {
				problems = append(problems, fmt.Sprintf("%s uses %s.%s", name, short, selector.Sel.Name))
			}
		}
		return true
	})
	return problems
}

func TestTheServerHasNoWayToTouchADisk(t *testing.T) {
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	checked := 0
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() {
			if name != "dist" && name != "testdata" {
				t.Errorf("folder %s is not covered by this test", name)
			}
			continue
		}
		if !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		source, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		checked++
		for _, problem := range sourceProblems(name, string(source)) {
			t.Error(problem)
		}
	}
	if checked < 5 {
		t.Errorf("only %d source files were checked", checked)
	}
	if module, _ := os.ReadFile("go.mod"); strings.Contains(string(module), "require") {
		t.Error("go.mod has a dependency: the server uses the standard library only")
	}
}

// The check above is only worth something if it fails when it should.
func TestTheDiskCheckCatchesViolations(t *testing.T) {
	for name, body := range map[string]string{
		"open":      "import \"os\"\nvar _, _ = os.Open(\"/etc/passwd\")",
		"openfile":  "import \"os\"\nvar _, _ = os.OpenFile(\"x\", 0, 0)",
		"create":    "import \"os\"\nvar _, _ = os.Create(\"x\")",
		"writefile": "import \"os\"\nvar _ = os.WriteFile(\"x\", nil, 0)",
		"readfile":  "import \"os\"\nvar _, _ = os.ReadFile(\"x\")",
		"dirfs":     "import \"os\"\nvar _ = os.DirFS(\"/\")",
		"root":      "import \"os\"\nvar _, _ = os.OpenRoot(\"/\")",
		"renamed":   "import disk \"os\"\nvar _, _ = disk.ReadFile(\"x\")",
		"dot":       "import . \"os\"\nvar _, _ = ReadFile(\"x\")",
		"httpdir":   "import \"net/http\"\nvar _ = http.Dir(\"/\")",
		"servefile": "import \"net/http\"\nvar _ = http.ServeFile",
		"fetch":     "import \"net/http\"\nvar _, _ = http.Get(\"http://example.com\")",
		"dial":      "import \"net\"\nvar _, _ = net.Dial(\"tcp\", \"x\")",
		"connect":   "import \"syscall\"\nvar _ = syscall.Connect(0, nil)",
		"socket":    "import \"syscall\"\nvar _, _ = syscall.Socket(0, 0, 0)",
		"syscall":   "import \"syscall\"\nvar _, _ = syscall.Open(\"x\", 0, 0)",
		"ioutil":    "import \"io/ioutil\"\nvar _ = ioutil.Discard",
		"exec":      "import \"os/exec\"\nvar _ = exec.Command(\"sh\")",
		"unsafe":    "import \"unsafe\"\nvar _ unsafe.Pointer",
		"cgo":       "import \"C\"",
		"library":   "import \"github.com/some/router\"\nvar _ = router.New()",
	} {
		if len(sourceProblems(name, "package main\n"+body+"\n")) == 0 {
			t.Errorf("%s: not caught", name)
		}
	}
	if problems := sourceProblems("ok", "package main\nimport \"os\"\nvar _ = os.Args\n"); len(problems) != 0 {
		t.Errorf("allowed code is refused: %v", problems)
	}
}
