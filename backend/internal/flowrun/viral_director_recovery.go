package flowrun

import (
	"context"
	"errors"
	"slices"
	"strconv"
)

var errDirectorUnsettled = errors.New("原视频任务已被网关接收，费用或结果尚未核对完成。为避免重复扣费，已暂停重新生成，请联系管理员核对原任务")

// A disconnected worker may have lost the result after the provider accepted
// the video. Check the original holds, including closed ones, before reserving
// credits, invalidating steps or invoking a renderer. Never compare retail
// credits with the gateway's procurement amounts or offset different holds.
func (s *Service) guardDirectorRecovery(ctx context.Context, uid, runID int64, g *Graph, pending map[string]bool) error {
	if g.directorJoin() == nil {
		return nil
	}
	if pending == nil {
		if s.onlyJoinsLeft(ctx, runID, g, "'queued','running','cancelled','failed'") {
			return nil
		}
	} else if !slices.ContainsFunc(g.Nodes, func(n Node) bool { return n.Tool == "generate_video" && pending[n.Ref] }) {
		return nil
	}
	// A recorded asynchronous step can precede the gateway reconciler. Do
	// not block merely because such a receipt is waiting for its next poll.
	var risk bool
	err := s.DB.QueryRowContext(ctx, `WITH attempts AS (
		SELECT h.id, SUM(IF(r.state='settled',r.amount_micro,0)) billed,
			SUM(r.http_status=202 AND r.state IN ('pending','review')) unresolved,
			SUM(r.http_status=202 AND r.state IN ('pending','review','settled')) accepted
		FROM ai_credit_holds h JOIN ai_gateway_receipts r ON r.hold_id=h.id AND r.user_id=h.user_id
		WHERE h.user_id=? AND h.ref_type='flow_run' AND h.ref_key=? GROUP BY h.id
	), recorded AS (
		SELECT u.hold_id, SUM(u.procurement_micro) procurement,
			SUM(m.kind IN ('video_gen','image_gen')) media
		FROM attempts a JOIN ai_gateway_usage u ON u.hold_id=a.id
		LEFT JOIN ai_usage_records m ON m.id=u.usage_id AND m.user_id=u.user_id
		WHERE u.user_id=? GROUP BY u.hold_id
	)
	SELECT EXISTS(SELECT 1 FROM attempts a LEFT JOIN recorded b ON b.hold_id=a.id
		WHERE a.billed > COALESCE(b.procurement,0) OR (a.unresolved>0 AND
			(a.billed >= COALESCE(b.procurement,0) OR a.accepted > COALESCE(b.media,0))))`,
		uid, strconv.FormatInt(runID, 10), uid).Scan(&risk)
	if err != nil {
		return errors.New("暂时无法核对原视频任务的计费记录，请稍后重试")
	}
	if risk {
		return errDirectorUnsettled
	}
	return nil
}
