package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/url"
	"path"
	"strings"

	"creator-backend/internal/httpx"
	"creator-backend/internal/linkimport"
	"creator-backend/internal/pubid"
	"creator-backend/internal/storage"
)

// Import product pages by finding images in JSON-LD, Open Graph, galleries and large page images, then validating and saving them.
// Store files under the user and register ai_assets with source=external and the source link in metadata_json so canvas and flowrun checkRef accept them.
// Use the SSRF-safe linkimport client. Allow public HTTP(S) on ports 80 and 443 and revalidate every redirect.

// linkImporter is replaced in tests (to reach httptest servers on loopback / random ports).
var linkImporter = linkimport.New(linkimport.Policy{})

type importedImage struct {
	ID        pubid.ID `json:"id,omitempty"`
	URL       string   `json:"url"`
	Width     int      `json:"width"`
	Height    int      `json:"height"`
	SourceURL string   `json:"source_url"`
}

// ImportLink handles POST /api/import/link {url, project_id?}.
func (a *App) ImportLink(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var body struct {
		URL       string   `json:"url"`
		ProjectID pubid.ID `json:"project_id"`
	}
	if err := httpx.ReadJSON(r, &body); err != nil {
		httpx.Error(w, "请求格式不正确", http.StatusBadRequest, map[string]any{"error": "invalid_json"})
		return
	}
	if body.ProjectID > 0 && a.DB != nil && !a.ownsProject(r, body.ProjectID.Int64(), uid) {
		httpx.Error(w, "项目不存在", http.StatusNotFound, map[string]any{"error": "project_not_found"})
		return
	}
	res, err := linkImporter.Import(r.Context(), body.URL)
	if err != nil {
		writeImportError(w, err, body.URL)
		return
	}
	a.saveImported(w, r, uid, body.ProjectID.Int64(), res)
}

// ImportImages handles POST /api/import/images {page_url, title, text, image_urls[], project_id?}:
// The bookmarklet collects images in the user's signed-in tab on sites that block server-side fetching, such as Taobao, JD and 1688.
// Fetch only those images with the same protected client, resolve originals and deduplicate them.
func (a *App) ImportImages(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	var body struct {
		PageURL   string   `json:"page_url"`
		Title     string   `json:"title"`
		Text      string   `json:"text"`
		ImageURLs []string `json:"image_urls"`
		ProjectID pubid.ID `json:"project_id"`
	}
	if err := httpx.ReadJSON(r, &body); err != nil {
		httpx.Error(w, "请求格式不正确", http.StatusBadRequest, map[string]any{"error": "invalid_json"})
		return
	}
	if body.ProjectID > 0 && a.DB != nil && !a.ownsProject(r, body.ProjectID.Int64(), uid) {
		httpx.Error(w, "项目不存在", http.StatusNotFound, map[string]any{"error": "project_not_found"})
		return
	}
	res, err := linkImporter.ImportImages(r.Context(), body.PageURL, body.Title, body.Text, body.ImageURLs)
	if err != nil {
		writeImportError(w, err, body.PageURL)
		return
	}
	a.saveImported(w, r, uid, body.ProjectID.Int64(), res)
}

func writeImportError(w http.ResponseWriter, err error, src string) {
	var ie *linkimport.Error
	if errors.As(err, &ie) {
		if ie.Err != nil {
			log.Printf("[import] link %q: %s (%v)", truncateURL(src), ie.Code, ie.Err)
		}
		httpx.Error(w, ie.Message, ie.Status, map[string]any{"error": ie.Code})
		return
	}
	httpx.Error(w, "打开商品页面失败，请检查链接或稍后重试", http.StatusBadGateway, map[string]any{"error": "link_fetch_failed"})
}

// saveImported stores the verified images in the user's storage and ai_assets (source = external) and writes the response.
func (a *App) saveImported(w http.ResponseWriter, r *http.Request, uid, projectID int64, res *linkimport.Result) {
	images := a.storeImported(r.Context(), uid, projectID, res)
	if len(images) == 0 {
		httpx.Error(w, "商品图保存失败，请稍后重试", http.StatusInternalServerError, map[string]any{"error": "import_save_failed"})
		return
	}
	httpx.OK(w, map[string]any{
		"title":      res.Title,
		"text":       res.Text,
		"source_url": res.SourceURL,
		"images":     images,
	})
}

// storeImported saves a validated image and its ai_assets row (source=external). The public API also uses it for image URLs.
func (a *App) storeImported(ctx context.Context, uid, projectID int64, res *linkimport.Result) []importedImage {
	var pid any
	if projectID > 0 {
		pid = projectID
	}
	images := make([]importedImage, 0, len(res.Images))
	for _, img := range res.Images {
		var sf *storage.StoredFile
		var err error
		if storage.IsImageCDN(img.SourceURL) {
			sf, err = a.Storage.GeneratedImage(img.SourceURL, img.Ext)
		} else {
			sf, err = a.Storage.SaveBytes(img.Data, img.Ext, img.Mime, sourceName(img.SourceURL, img.Ext), "imports")
		}
		if err != nil {
			log.Printf("[import] save image: %v", err)
			continue
		}
		meta, _ := json.Marshal(map[string]string{"source_url": img.SourceURL, "page_url": res.SourceURL})
		out := importedImage{URL: sf.URL, Width: img.Width, Height: img.Height, SourceURL: img.SourceURL}
		if a.DB != nil {
			r2, err := a.DB.ExecContext(ctx,
				`INSERT INTO ai_assets (user_id, project_id, type, source, filename, original_filename, mime_type, file_size, width, height, url, metadata_json)
				 VALUES (?, ?, 'image', 'external', ?, ?, ?, ?, ?, ?, ?, ?)`,
				uid, pid, sf.Filename, sf.OriginalFilename, sf.MimeType, sf.FileSize, img.Width, img.Height, sf.URL, string(meta),
			)
			if err != nil {
				log.Printf("[import] insert asset: %v", err)
				a.Storage.DeleteByURL(sf.URL)
				continue
			}
			aid, _ := r2.LastInsertId()
			out.ID = pubid.ID(aid)
		}
		images = append(images, out)
	}
	return images
}

// sourceName is the original file name recorded for an imported image.
func sourceName(src, ext string) string {
	name := "product." + ext
	if u, err := url.Parse(src); err == nil {
		if b := path.Base(u.Path); b != "" && b != "/" && b != "." {
			name = b
		}
	}
	if r := []rune(name); len(r) > 120 {
		name = string(r[:120])
	}
	return name
}

func truncateURL(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 200 {
		return s[:200] + "…"
	}
	return s
}
