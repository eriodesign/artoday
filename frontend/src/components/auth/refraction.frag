// Diagonal prism bands inspired by Designali's Shader Animation on 21st.dev.
precision highp float;
uniform vec2 size;
uniform float time;

void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * size) * (2.0 / min(size.x, size.y));
  float facet = mod(p.x + p.y, 0.2);
  float radius = length(p) - facet;
  // Stagger the next wave so the panel stays lit as the leading edge leaves.
  float cycle = 1.55;
  float phase = mod(0.53 + time * 0.14, cycle);
  vec3 light = vec3(0.0);
  for (int i = 1; i <= 4; ++i) {
    float band = float(i);
    vec3 offset = vec3(0.05, 0.0, -0.05) + (band * 0.05 + phase - radius);
    vec3 d = abs(mod(offset + 0.5 * cycle, cycle) - 0.5 * cycle);
    light += (0.002 * band * band) / max(d, vec3(0.001));
  }
  // Keep the moving spectrum around the type, even while a band crosses the center.
  vec2 uv = gl_FragCoord.xy / size * 2.0 - 1.0;
  float rim = smoothstep(0.67, 1.06, length(uv * vec2(1.0, 1.62)));
  vec3 shade = light / (1.0 + light * 4.0) * 0.75 + vec3(0.022, 0.024, 0.033);
  gl_FragColor = vec4(mix(shade, min(light, vec3(1.0)), rim), 1.);
}
