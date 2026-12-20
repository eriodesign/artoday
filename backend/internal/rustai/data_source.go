package rustai

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
)

// DataQueryResult represents one synchronous call to POST /v1/data/query on Suanxi.
type DataQueryResult struct {
	Source    string         `json:"source"`
	Data      map[string]any `json:"data"`
	CostUSD   float64        `json:"cost_usd"`
	CostMicro int64          `json:"cost_micro"`
	Raw       map[string]any `json:"-"`
}

// DataQuery invokes POST /v1/data/query with the existing Suanxi API key.
// See suanxi/DATA_SOURCES.md for the exact contract.
func (c *Client) DataQuery(ctx context.Context, apiKey, source string, params map[string]any, maxCostMicro int64) (*DataQueryResult, error) {
	key := c.effectiveKey(apiKey)
	if key == "" {
		return nil, ErrMissingKey
	}
	source = strings.TrimSpace(source)
	if source == "" {
		return nil, fmt.Errorf("missing data source id")
	}
	payload := map[string]any{
		"source": source,
		"params": params,
	}
	if payload["params"] == nil {
		payload["params"] = map[string]any{}
	}
	if maxCostMicro > 0 {
		payload["max_cost_micro"] = maxCostMicro
	}
	rawBody, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/v1/data/query", bytes.NewReader(rawBody))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 12*1024*1024))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, parseGatewayError(resp.StatusCode, body)
	}
	var parsed map[string]any
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, fmt.Errorf("invalid data query json: %w", err)
	}
	usage := asMap(parsed["usage"])
	costMicro := int64(extractFloat(usage, "cost_micro", 0))
	costUSD := extractFloat(usage, "cost_usd", float64(costMicro)/1e6)
	data := asMap(parsed["data"])
	if data == nil {
		data = map[string]any{}
	}
	return &DataQueryResult{
		Source:    source,
		Data:      data,
		CostUSD:   costUSD,
		CostMicro: costMicro,
		Raw:       parsed,
	}, nil
}
