package agent

import "testing"

func TestWigProductIndex(t *testing.T) {
	for _, tc := range []struct {
		roles []string
		want  int
	}{
		{[]string{"primary_1", "model_1"}, 0},
		{[]string{"primary_1", "model_1", "aux_1"}, 0},
		{[]string{"anchor", "model_1", "primary_1"}, 2},
		{[]string{"anchor_1", "model_1", "primary_1"}, 2},
		{[]string{"model_1", "primary_1"}, -1},
		{[]string{"anchor", "primary_1", "model_1"}, -1},
		{[]string{"anchor_1", "model_1", "model_1"}, -1},
		{[]string{"primary_1", "model_1", "aux_1", "wigSetting", "wigPose"}, 0},
		{[]string{"anchor_1", "model_1", "primary_1", "wigSetting", "wigPose", "wigOutfit"}, 2},
		{[]string{"primary_1", "model_1", "wigPose", "wigSetting"}, -1},
		{[]string{"primary_1", "model_1", "wigPose", "wigPose"}, -1},
		{[]string{"primary_1", "model_1", "wigOutfit"}, -1},
		{nil, -1},
	} {
		if got := wigProductIndex(tc.roles); got != tc.want {
			t.Errorf("roles %v: got %d, want %d", tc.roles, got, tc.want)
		}
	}
}
