package linkimport

import (
	"net/http"
	"net/url"
	"time"
)

// SafeClient 给别的模块（例如 API 完成回调的投递）用：和抓商品页同一套防 SSRF 规则——
// 只连公网 http/https 的 80/443，直连校验过的 IP，每次跳转重新校验，忽略环境代理。
func (p Policy) SafeClient(timeout time.Duration) *http.Client { return p.newClient(timeout) }

// CheckURL 在发请求之前校验目标地址（协议、端口、带账号密码、内网域名等）。
func (p Policy) CheckURL(u *url.URL) error { return p.checkURL(u) }
