// transfer：把本地的一个账号连同全部数据搬到另一套部署（例如 artoday.app）。
//
//	transfer export -email X -out DIR   本机运行（读本地 .env）：行数据 → DIR/bundle.json（引擎密钥用本地 APP_KEY 解密成明文，文件 600），
//	                                    引用到的存储文件 → DIR/files/<存储相对路径>
//	transfer import -in DIR [-chown U]  服务器运行（读服务器 .env）：按新 id 插入并重映射外键；引擎密钥用服务器 APP_KEY 重新加密；
//	                                    文件拷进 STORAGE_DIR，私有模特目录改成新 id 的公开 hash；画布 / 运行 / 模板 JSON 里的模特 id 和私有路径改写
//
// 只搬「账号的数据」：日志类表（调用记录、积分流水、旧工作流运行）不搬，积分余额照抄。导入前把所有表的自增起点调到一个随机的大数（id 不从 1 开始）。
package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"math/rand"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"creator-backend/internal/config"
	"creator-backend/internal/db"
	"creator-backend/internal/pubid"
	"creator-backend/internal/security"
)

type row = map[string]any

type cred struct {
	ProviderName string `json:"provider_name"`
	Label        string `json:"label"`
	Kind         string `json:"kind"`
	Status       string `json:"status"`
	Plain        string `json:"plain"`
}

type bundle struct {
	ExportedAt  string           `json:"exported_at"`
	User        row              `json:"user"`
	Credentials []cred           `json:"credentials"`
	Tables      map[string][]row `json:"tables"`
	Files       []string         `json:"files"`
	Missing     []string         `json:"missing"`
}

func main() {
	if len(os.Args) < 2 {
		log.Fatal("usage: transfer export -email X -out DIR | transfer import -in DIR")
	}
	switch os.Args[1] {
	case "export":
		fs := flag.NewFlagSet("export", flag.ExitOnError)
		email := fs.String("email", "", "account email")
		out := fs.String("out", "", "output directory")
		_ = fs.Parse(os.Args[2:])
		if *email == "" || *out == "" {
			log.Fatal("export needs -email and -out")
		}
		if err := export(*email, *out); err != nil {
			log.Fatal(err)
		}
	case "import":
		fs := flag.NewFlagSet("import", flag.ExitOnError)
		in := fs.String("in", "", "bundle directory")
		owner := fs.String("chown", "", "chown copied files to this user:group")
		_ = fs.Parse(os.Args[2:])
		if *in == "" {
			log.Fatal("import needs -in")
		}
		if err := importBundle(*in, *owner); err != nil {
			log.Fatal(err)
		}
	default:
		log.Fatal("unknown command " + os.Args[1])
	}
}

// ── export ──────────────────────────────────────────────────────────────────

func selectRows(ctx context.Context, d *sql.DB, q string, args ...any) ([]row, error) {
	rs, err := d.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rs.Close()
	cols, _ := rs.Columns()
	var out []row
	for rs.Next() {
		vals := make([]sql.RawBytes, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rs.Scan(ptrs...); err != nil {
			return nil, err
		}
		r := row{}
		for i, c := range cols {
			if vals[i] == nil {
				r[c] = nil
			} else {
				r[c] = string(vals[i])
			}
		}
		out = append(out, r)
	}
	return out, rs.Err()
}

func ids(rows []row, col string) []any {
	var out []any
	for _, r := range rows {
		if v, ok := r[col].(string); ok && v != "" {
			out = append(out, v)
		}
	}
	return out
}

func inClause(n int) string {
	if n == 0 {
		return "(NULL)"
	}
	return "(" + strings.TrimSuffix(strings.Repeat("?,", n), ",") + ")"
}

var reStorage = regexp.MustCompile(`/storage/((?:uploads|generated|imports|assets|thumbs|private/talents/\d+)/[^"'\s?#)\\]+)`)

func export(email, out string) error {
	cfg := config.Load()
	d, err := db.Open(cfg)
	if err != nil {
		return err
	}
	defer d.Close()
	ctx := context.Background()
	b := bundle{ExportedAt: time.Now().Format(time.RFC3339), Tables: map[string][]row{}}
	users, err := selectRows(ctx, d, `SELECT * FROM users WHERE email=?`, email)
	if err != nil || len(users) != 1 {
		return fmt.Errorf("account %s not found (%v)", email, err)
	}
	b.User = users[0]
	uid := b.User["id"]

	creds, err := selectRows(ctx, d, `SELECT c.*, p.name AS provider_name FROM ai_provider_credentials c JOIN ai_providers p ON p.id=c.provider_id WHERE c.owner_id=?`, uid)
	if err != nil {
		return err
	}
	for _, c := range creds {
		plain, err := security.Decrypt(cfg.AppKey, str(c["cred_json_encrypted"]))
		if err != nil {
			return fmt.Errorf("decrypt credential %s: %w", str(c["id"]), err)
		}
		b.Credentials = append(b.Credentials, cred{ProviderName: str(c["provider_name"]), Label: str(c["label"]), Kind: str(c["kind"]), Status: str(c["status"]), Plain: plain})
	}

	q := func(table, query string, args ...any) error {
		rs, err := selectRows(ctx, d, query, args...)
		if err != nil {
			return fmt.Errorf("%s: %w", table, err)
		}
		b.Tables[table] = rs
		return nil
	}
	if err := q("ai_projects", `SELECT * FROM ai_projects WHERE user_id=?`, uid); err != nil {
		return err
	}
	pids := ids(b.Tables["ai_projects"], "id")
	_ = q("ai_canvases", `SELECT * FROM ai_canvases WHERE project_id IN `+inClause(len(pids)), pids...)
	cids := ids(b.Tables["ai_canvases"], "id")
	_ = q("ai_canvas_versions", `SELECT * FROM ai_canvas_versions WHERE canvas_id IN `+inClause(len(cids)), cids...)
	_ = q("ai_workflows", `SELECT * FROM ai_workflows WHERE project_id IN `+inClause(len(pids)), pids...)
	wids := ids(b.Tables["ai_workflows"], "id")
	for _, t := range []string{"ai_workflow_groups", "ai_workflow_nodes", "ai_workflow_edges", "ai_workflow_versions"} {
		if err := q(t, `SELECT * FROM `+t+` WHERE workflow_id IN `+inClause(len(wids)), wids...); err != nil {
			return err
		}
	}
	for _, t := range []struct{ name, query string }{
		{"ai_assets", `SELECT * FROM ai_assets WHERE user_id=?`},
		{"ai_talents", `SELECT * FROM ai_talents WHERE user_id=?`},
		{"ai_talent_assets", `SELECT * FROM ai_talent_assets WHERE user_id=?`},
		{"ai_talent_usages", `SELECT * FROM ai_talent_usages WHERE user_id=?`},
		{"ai_flow_runs", `SELECT * FROM ai_flow_runs WHERE user_id=?`},
		{"ai_templates", `SELECT * FROM ai_templates WHERE author_id=?`},
		{"ai_prompts", `SELECT * FROM ai_prompts WHERE user_id=?`},
		{"ai_brand_kits", `SELECT * FROM ai_brand_kits WHERE owner_id=?`},
	} {
		if err := q(t.name, t.query, uid); err != nil {
			return err
		}
	}
	aids := ids(b.Tables["ai_assets"], "id")
	_ = q("ai_asset_versions", `SELECT * FROM ai_asset_versions WHERE asset_id IN `+inClause(len(aids)), aids...)
	rids := ids(b.Tables["ai_flow_runs"], "id")
	_ = q("ai_flow_run_items", `SELECT * FROM ai_flow_run_items WHERE run_id IN `+inClause(len(rids)), rids...)
	_ = q("ai_flow_run_steps", `SELECT * FROM ai_flow_run_steps WHERE run_id IN `+inClause(len(rids)), rids...)

	// 引用到的存储文件：所有行里出现的 /storage/... 路径 + 自己模特的整个私有目录
	own := map[string]bool{}
	for _, t := range b.Tables["ai_talents"] {
		own[str(t["id"])] = true
	}
	seen := map[string]bool{}
	var walkStr func(s string)
	walkStr = func(s string) {
		for _, m := range reStorage.FindAllStringSubmatch(s, -1) {
			rel := m[1]
			if strings.HasPrefix(rel, "private/talents/") {
				tid := strings.SplitN(strings.TrimPrefix(rel, "private/talents/"), "/", 2)[0]
				if !own[tid] {
					continue // 别人的模特文件不搬
				}
			}
			seen[rel] = true
		}
	}
	for _, rs := range b.Tables {
		for _, r := range rs {
			for _, v := range r {
				if s, ok := v.(string); ok && strings.Contains(s, "/storage/") {
					walkStr(s)
				}
			}
		}
	}
	for tid := range own {
		dir := filepath.Join(cfg.StorageDir, "private", "talents", tid)
		_ = filepath.Walk(dir, func(p string, info os.FileInfo, err error) error {
			if err == nil && !info.IsDir() {
				rel, _ := filepath.Rel(cfg.StorageDir, p)
				seen[filepath.ToSlash(rel)] = true
			}
			return nil
		})
	}
	if err := os.MkdirAll(filepath.Join(out, "files"), 0o700); err != nil {
		return err
	}
	for rel := range seen {
		src := filepath.Join(cfg.StorageDir, filepath.FromSlash(rel))
		if _, err := os.Stat(src); err != nil {
			b.Missing = append(b.Missing, rel)
			continue
		}
		dst := filepath.Join(out, "files", filepath.FromSlash(rel))
		if err := copyFile(src, dst); err != nil {
			return err
		}
		b.Files = append(b.Files, rel)
	}
	sort.Strings(b.Files)
	sort.Strings(b.Missing)
	data, _ := json.Marshal(b)
	if err := os.WriteFile(filepath.Join(out, "bundle.json"), data, 0o600); err != nil {
		return err
	}
	counts := []string{}
	for t, rs := range b.Tables {
		counts = append(counts, fmt.Sprintf("%s=%d", t, len(rs)))
	}
	sort.Strings(counts)
	log.Printf("exported %s: credentials=%d files=%d missing=%d %s", email, len(b.Credentials), len(b.Files), len(b.Missing), strings.Join(counts, " "))
	return nil
}

// ── import ──────────────────────────────────────────────────────────────────

func importBundle(in, owner string) error {
	cfg := config.Load()
	pubid.SetKey(cfg.AppKey)
	d, err := db.Open(cfg)
	if err != nil {
		return err
	}
	defer d.Close()
	ctx := context.Background()
	raw, err := os.ReadFile(filepath.Join(in, "bundle.json"))
	if err != nil {
		return err
	}
	var b bundle
	if err := json.Unmarshal(raw, &b); err != nil {
		return err
	}
	email := str(b.User["email"])
	var exists int
	if err := d.QueryRowContext(ctx, `SELECT COUNT(*) FROM users WHERE email=?`, email).Scan(&exists); err != nil {
		return err
	}
	if exists > 0 {
		return fmt.Errorf("目标库已经有 %s，停止（不覆盖）", email)
	}
	if err := bumpAutoIncrement(ctx, d); err != nil {
		return err
	}

	tx, err := d.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	ins := func(table string, r row, set map[string]any, drop ...string) (int64, error) {
		cols, vals := []string{}, []any{}
		skip := map[string]bool{"id": true}
		for _, c := range drop {
			skip[c] = true
		}
		keys := make([]string, 0, len(r))
		for k := range r {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			if skip[k] {
				continue
			}
			v := r[k]
			if nv, ok := set[k]; ok {
				v = nv
			}
			cols = append(cols, "`"+k+"`")
			vals = append(vals, v)
		}
		res, err := tx.ExecContext(ctx, "INSERT INTO `"+table+"` ("+strings.Join(cols, ",")+") VALUES ("+strings.TrimSuffix(strings.Repeat("?,", len(cols)), ",")+")", vals...)
		if err != nil {
			return 0, fmt.Errorf("insert %s: %w", table, err)
		}
		return res.LastInsertId()
	}
	m := map[string]map[string]int64{} // table → old id → new id
	put := func(t, old string, id int64) {
		if m[t] == nil {
			m[t] = map[string]int64{}
		}
		m[t][old] = id
	}
	mapID := func(t string, v any) any {
		s := str(v)
		if s == "" {
			return nil
		}
		if id, ok := m[t][s]; ok {
			return id
		}
		return nil
	}

	// 用户 + 引擎密钥
	newUID, err := ins("users", b.User, map[string]any{"current_plan_id": nil})
	if err != nil {
		return err
	}
	for _, c := range b.Credentials {
		var pid int64
		if err := tx.QueryRowContext(ctx, `SELECT id FROM ai_providers WHERE name=?`, c.ProviderName).Scan(&pid); err != nil {
			return fmt.Errorf("provider %s missing in target: %w", c.ProviderName, err)
		}
		enc, err := security.Encrypt(cfg.AppKey, c.Plain)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO ai_provider_credentials (provider_id, owner_id, team_id, label, kind, cred_json_encrypted, status) VALUES (?,?,NULL,?,?,?,?)`,
			pid, newUID, c.Label, c.Kind, enc, firstNonEmpty(c.Status, "active")); err != nil {
			return err
		}
	}

	// 模特先插（JSON 改写要用新 id）
	talentHash := map[string]string{} // 旧 id → 新公开 hash
	for _, t := range b.Tables["ai_talents"] {
		id, err := ins("ai_talents", t, map[string]any{"user_id": newUID})
		if err != nil {
			return err
		}
		put("ai_talents", str(t["id"]), id)
		talentHash[str(t["id"])] = pubid.Encode(id)
	}
	rw := &rewriter{talents: m["ai_talents"], hashes: talentHash}
	rwi := &rewriter{talents: m["ai_talents"], hashes: talentHash, internal: true}
	appID := func(v any) any { // "talent:<旧 id>" → "talent:<新内部 id>"（运行表存内部 id）
		s := str(v)
		if rest, ok := strings.CutPrefix(s, "talent:"); ok {
			if id, ok := m["ai_talents"][rest]; ok {
				return "talent:" + strconv.FormatInt(id, 10)
			}
		}
		return v
	}
	for _, t := range b.Tables["ai_talents"] {
		if _, err := tx.ExecContext(ctx, `UPDATE ai_talents SET cover_url=?, consent_json=? WHERE id=?`, rw.value(t["cover_url"]), rw.value(t["consent_json"]), m["ai_talents"][str(t["id"])]); err != nil {
			return err
		}
	}

	for _, p := range b.Tables["ai_projects"] {
		id, err := ins("ai_projects", p, map[string]any{"user_id": newUID, "team_id": nil, "cover_asset_id": nil, "cover_url": rw.value(p["cover_url"])})
		if err != nil {
			return err
		}
		put("ai_projects", str(p["id"]), id)
	}
	for _, a := range b.Tables["ai_assets"] {
		id, err := ins("ai_assets", a, map[string]any{"user_id": newUID, "project_id": mapID("ai_projects", a["project_id"]), "url": rw.value(a["url"]), "metadata_json": rw.value(a["metadata_json"])})
		if err != nil {
			return err
		}
		put("ai_assets", str(a["id"]), id)
	}
	for _, p := range b.Tables["ai_projects"] {
		if v := mapID("ai_assets", p["cover_asset_id"]); v != nil {
			_, _ = tx.ExecContext(ctx, `UPDATE ai_projects SET cover_asset_id=? WHERE id=?`, v, m["ai_projects"][str(p["id"])])
		}
	}
	for _, v := range b.Tables["ai_asset_versions"] {
		if _, err := ins("ai_asset_versions", v, map[string]any{"asset_id": mapID("ai_assets", v["asset_id"]), "parent_version_id": nil, "produced_by_run_id": nil, "url": rw.value(v["url"]), "thumbnail_url": rw.value(v["thumbnail_url"])}); err != nil {
			return err
		}
	}
	for _, c := range b.Tables["ai_canvases"] {
		id, err := ins("ai_canvases", c, map[string]any{"project_id": mapID("ai_projects", c["project_id"]), "canvas_json": rw.value(c["canvas_json"])})
		if err != nil {
			return err
		}
		put("ai_canvases", str(c["id"]), id)
	}
	for _, v := range b.Tables["ai_canvas_versions"] {
		if _, err := ins("ai_canvas_versions", v, map[string]any{"canvas_id": mapID("ai_canvases", v["canvas_id"]), "created_by": newUID, "doc_json": rw.value(v["doc_json"])}); err != nil {
			return err
		}
	}
	for _, w := range b.Tables["ai_workflows"] {
		id, err := ins("ai_workflows", w, map[string]any{"project_id": mapID("ai_projects", w["project_id"]), "app_config_json": rw.value(w["app_config_json"])})
		if err != nil {
			return err
		}
		put("ai_workflows", str(w["id"]), id)
	}
	for _, g := range b.Tables["ai_workflow_groups"] {
		id, err := ins("ai_workflow_groups", g, map[string]any{"workflow_id": mapID("ai_workflows", g["workflow_id"])})
		if err != nil {
			return err
		}
		put("ai_workflow_groups", str(g["id"]), id)
	}
	for _, n := range b.Tables["ai_workflow_nodes"] {
		if _, err := ins("ai_workflow_nodes", n, map[string]any{"workflow_id": mapID("ai_workflows", n["workflow_id"]), "group_id": mapID("ai_workflow_groups", n["group_id"]), "config_json": rw.value(n["config_json"])}); err != nil {
			return err
		}
	}
	for _, e := range b.Tables["ai_workflow_edges"] {
		if _, err := ins("ai_workflow_edges", e, map[string]any{"workflow_id": mapID("ai_workflows", e["workflow_id"])}); err != nil {
			return err
		}
	}
	for _, v := range b.Tables["ai_workflow_versions"] {
		if _, err := ins("ai_workflow_versions", v, map[string]any{"workflow_id": mapID("ai_workflows", v["workflow_id"]), "created_by": newUID, "snapshot_json": rw.value(v["snapshot_json"])}); err != nil {
			return err
		}
	}
	for _, r := range b.Tables["ai_flow_runs"] {
		status := str(r["status"])
		if status == "queued" || status == "running" {
			status = "interrupted"
		}
		id, err := ins("ai_flow_runs", r, map[string]any{"user_id": newUID, "project_id": mapID("ai_projects", r["project_id"]), "runner": "", "status": status, "app_id": appID(r["app_id"]),
			"graph_json": rwi.value(r["graph_json"]), "inputs_json": rwi.value(r["inputs_json"]), "meta_json": rwi.value(r["meta_json"])})
		if err != nil {
			return err
		}
		put("ai_flow_runs", str(r["id"]), id)
	}
	for _, it := range b.Tables["ai_flow_run_items"] {
		id, err := ins("ai_flow_run_items", it, map[string]any{"run_id": mapID("ai_flow_runs", it["run_id"]), "inputs_json": rwi.value(it["inputs_json"]),
			"overrides_json": rwi.value(it["overrides_json"]), "final_json": rwi.value(it["final_json"]), "qa_json": rwi.value(it["qa_json"])})
		if err != nil {
			return err
		}
		put("ai_flow_run_items", str(it["id"]), id)
	}
	for _, s := range b.Tables["ai_flow_run_steps"] {
		if _, err := ins("ai_flow_run_steps", s, map[string]any{"run_id": mapID("ai_flow_runs", s["run_id"]), "item_id": mapID("ai_flow_run_items", s["item_id"]),
			"args_json": rwi.value(s["args_json"]), "outputs_json": rwi.value(s["outputs_json"]), "result_json": rwi.value(s["result_json"])}); err != nil {
			return err
		}
	}
	for _, a := range b.Tables["ai_talent_assets"] {
		id, err := ins("ai_talent_assets", a, map[string]any{"talent_id": mapID("ai_talents", a["talent_id"]), "user_id": newUID, "parent_asset_id": nil,
			"run_id": mapID("ai_flow_runs", a["run_id"]), "url": rw.value(a["url"]), "poster_url": rw.value(a["poster_url"]), "qa_json": rw.value(a["qa_json"])})
		if err != nil {
			return err
		}
		put("ai_talent_assets", str(a["id"]), id)
	}
	for _, a := range b.Tables["ai_talent_assets"] {
		if v := mapID("ai_talent_assets", a["parent_asset_id"]); v != nil {
			_, _ = tx.ExecContext(ctx, `UPDATE ai_talent_assets SET parent_asset_id=? WHERE id=?`, v, m["ai_talent_assets"][str(a["id"])])
		}
	}
	for _, u := range b.Tables["ai_talent_usages"] {
		if _, err := ins("ai_talent_usages", u, map[string]any{"talent_id": mapID("ai_talents", u["talent_id"]), "user_id": newUID, "run_id": mapID("ai_flow_runs", u["run_id"])}); err != nil {
			return err
		}
	}
	for _, t := range b.Tables["ai_templates"] {
		if _, err := ins("ai_templates", t, map[string]any{"author_id": newUID, "workflow_json": rw.value(t["workflow_json"]), "cover_url": rw.value(t["cover_url"])}); err != nil {
			return err
		}
	}
	for _, p := range b.Tables["ai_prompts"] {
		if _, err := ins("ai_prompts", p, map[string]any{"user_id": newUID}); err != nil {
			return err
		}
	}
	for _, k := range b.Tables["ai_brand_kits"] {
		if _, err := ins("ai_brand_kits", k, map[string]any{"owner_id": newUID, "project_id": mapID("ai_projects", k["project_id"]), "logo_asset_id": mapID("ai_assets", k["logo_asset_id"])}); err != nil {
			return err
		}
	}

	// 文件先拷，再提交：拷失败就整体回滚
	copied := 0
	for _, rel := range b.Files {
		dstRel := rw.path(rel)
		dst := filepath.Join(cfg.StorageDir, filepath.FromSlash(dstRel))
		if err := copyFile(filepath.Join(in, "files", filepath.FromSlash(rel)), dst); err != nil {
			return err
		}
		copied++
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if owner != "" {
		if out, err := exec.Command("chown", "-R", owner, cfg.StorageDir).CombinedOutput(); err != nil {
			log.Printf("chown: %v %s", err, out)
		}
	}
	counts := []string{}
	for t, mm := range m {
		counts = append(counts, fmt.Sprintf("%s=%d", t, len(mm)))
	}
	sort.Strings(counts)
	fmt.Printf("imported %s → user %d (public %s); files=%d; %s\n", email, newUID, pubid.Encode(newUID), copied, strings.Join(counts, " "))
	return nil
}

// bumpAutoIncrement：每张表的自增起点调到 [100000, 1000000) 里的随机数（只调还没超过的），id 不从 1 开始
func bumpAutoIncrement(ctx context.Context, d *sql.DB) error {
	// MySQL 8 的 information_schema 统计默认缓存一天：刚重建的表 AUTO_INCREMENT 读出来是旧值 / NULL，会被漏掉。
	// 用同一个连接关掉缓存再读；拿不到的表按「有自增主键」一律调整
	conn, err := d.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	_, _ = conn.ExecContext(ctx, `SET SESSION information_schema_stats_expiry = 0`)
	rs, err := conn.QueryContext(ctx, `SELECT t.table_name, COALESCE(t.auto_increment, 0) FROM information_schema.tables t
		JOIN information_schema.columns c ON c.table_schema=t.table_schema AND c.table_name=t.table_name AND c.extra LIKE '%auto_increment%'
		WHERE t.table_schema=DATABASE() AND t.table_type='BASE TABLE'`)
	if err != nil {
		return err
	}
	type t struct {
		name string
		ai   int64
	}
	var list []t
	for rs.Next() {
		var x t
		if rs.Scan(&x.name, &x.ai) == nil {
			list = append(list, x)
		}
	}
	rs.Close()
	rng := rand.New(rand.NewSource(time.Now().UnixNano()))
	for _, x := range list {
		if x.ai >= 100000 || x.name == "ai_migrations" {
			continue
		}
		next := 100000 + rng.Int63n(900000)
		if _, err := conn.ExecContext(ctx, "ALTER TABLE `"+x.name+"` AUTO_INCREMENT = "+strconv.FormatInt(next, 10)); err != nil {
			return fmt.Errorf("auto_increment %s: %w", x.name, err)
		}
	}
	return nil
}

// ── JSON / 路径改写 ─────────────────────────────────────────────────────────

type rewriter struct {
	talents map[string]int64  // 旧模特 id → 新 id
	hashes  map[string]string // 旧模特 id → 新公开 hash
	// internal：服务端运行的表在库里存内部 id（talent_id 写新的数字 id），画布 / 模板这类前端直接读的 JSON 写公开 hash
	internal bool
}

var (
	rePrivate = regexp.MustCompile(`/storage/private/talents/(\d+)/([^"'\s?#)\\]*)(\?sig=[0-9A-Za-z_\-]+)?`)
	reLocal   = regexp.MustCompile(`https?://(?:127\.0\.0\.1|localhost):\d+(/storage/)`)
	reGroup   = regexp.MustCompile(`^talent:(\d+)$`)
)

// path maps a storage-relative path (private talent dirs → new hash dir).
func (rw *rewriter) path(rel string) string {
	if rest, ok := strings.CutPrefix(rel, "private/talents/"); ok {
		parts := strings.SplitN(rest, "/", 2)
		if h, ok := rw.hashes[parts[0]]; ok && len(parts) == 2 {
			return "private/talents/" + h + "/" + parts[1]
		}
	}
	return rel
}

func (rw *rewriter) str(s string) string {
	s = reLocal.ReplaceAllString(s, "$1")
	s = rePrivate.ReplaceAllStringFunc(s, func(m string) string {
		sub := rePrivate.FindStringSubmatch(m)
		if h, ok := rw.hashes[sub[1]]; ok {
			return "/storage/private/talents/" + h + "/" + sub[2] // 签名作废：打开时会重新签
		}
		return m
	})
	if g := reGroup.FindStringSubmatch(s); g != nil {
		if h, ok := rw.hashes[g[1]]; ok {
			return "talent:" + h
		}
	}
	return s
}

func (rw *rewriter) talentRef(v any) (any, bool) {
	key := ""
	switch x := v.(type) {
	case json.Number:
		key = x.String()
	case string:
		key = x
	}
	if h, ok := rw.hashes[key]; ok {
		if rw.internal {
			return json.Number(strconv.FormatInt(rw.talents[key], 10)), true
		}
		return h, true
	}
	return v, false
}

func (rw *rewriter) walk(v any) any {
	switch x := v.(type) {
	case map[string]any:
		for k, val := range x {
			if k == "talent_id" {
				if nv, ok := rw.talentRef(val); ok {
					x[k] = nv
					continue
				}
			}
			if k == "talent" {
				if tm, ok := val.(map[string]any); ok {
					if nv, ok := rw.talentRef(tm["id"]); ok {
						tm["id"] = nv
					}
				}
			}
			x[k] = rw.walk(val)
		}
		return x
	case []any:
		for i := range x {
			x[i] = rw.walk(x[i])
		}
		return x
	case string:
		return rw.str(x)
	default:
		return v
	}
}

// value rewrites a column value: JSON documents are walked (talent ids, private paths), plain strings get path rewrites.
func (rw *rewriter) value(v any) any {
	s, ok := v.(string)
	if !ok || s == "" {
		return v
	}
	t := strings.TrimSpace(s)
	if strings.HasPrefix(t, "{") || strings.HasPrefix(t, "[") {
		dec := json.NewDecoder(strings.NewReader(t))
		dec.UseNumber()
		var doc any
		if err := dec.Decode(&doc); err == nil {
			var buf bytes.Buffer
			enc := json.NewEncoder(&buf)
			enc.SetEscapeHTML(false)
			if err := enc.Encode(rw.walk(doc)); err == nil {
				return strings.TrimRight(buf.String(), "\n")
			}
		}
	}
	return rw.str(s)
}

// ── helpers ─────────────────────────────────────────────────────────────────

func str(v any) string {
	if v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return s
	}
	return fmt.Sprint(v)
}

func firstNonEmpty(v ...string) string {
	for _, s := range v {
		if s != "" {
			return s
		}
	}
	return ""
}

func copyFile(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

var _ = errors.New
