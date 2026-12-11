// Ajuste de cor por material: matiz, saturação, brilho e "colorir".
// A mesma conta existe em GLSL (preview ao vivo) e em JS (gravada na textura do VRM).
import * as THREE from './vendor/three/build/three.module.min.js';

export const defaultAdj = () => ({ hue: 0, sat: 1, bright: 1, colz: '#ff6a4d', amt: 0 });
export const isIdentity = a => !a || (!a.hue && a.sat === 1 && a.bright === 1 && !a.amt);

const GLSL = /* glsl */`
uniform vec3 vrcAdj;   // hue (0..1), saturação, brilho
uniform vec4 vrcColz;  // cor do "colorir" (sRGB) + intensidade
vec3 vrcToS(vec3 c){ c = max(c, 0.0); return mix(c * 12.92, pow(c, vec3(1.0/2.4)) * 1.055 - 0.055, step(0.0031308, c)); }
vec3 vrcToL(vec3 c){ c = max(c, 0.0); return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 vrcHsv(vec3 c){ vec4 K = vec4(0.0, -1.0/3.0, 2.0/3.0, -1.0); vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g)); vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r)); float d = q.x - min(q.w, q.y); return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x); }
vec3 vrcRgb(vec3 c){ vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0/3.0, 1.0/3.0)) * 6.0 - 3.0); return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y); }
vec3 vrcAdjust(vec3 lin){
  vec3 c = vrcToS(lin);
  vec3 h = vrcHsv(c); h.x = fract(h.x + vrcAdj.x); h.y = clamp(h.y * vrcAdj.y, 0.0, 1.0); h.z = h.z * vrcAdj.z;
  c = vrcRgb(h);
  float l = dot(c, vec3(0.299, 0.587, 0.114)); float lt = max(dot(vrcColz.rgb, vec3(0.299, 0.587, 0.114)), 0.001);
  c = mix(c, clamp(vrcColz.rgb * (l / lt), 0.0, 1.0), vrcColz.a);
  return vrcToL(clamp(c, 0.0, 1.0));
}
`;

// Instala o ajuste num MeshBasicMaterial (sem recompilar quando os valores mudam)
export function installAdjust(mat) {
  const u = { vrcAdj: { value: new THREE.Vector3(0, 1, 1) }, vrcColz: { value: new THREE.Vector4(1, 0.4, 0.3, 0) } };
  mat.userData.adjU = u;
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, u);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + GLSL)
      .replace('#include <map_fragment>', `
#ifdef USE_MAP
  vec4 sampledDiffuseColor = texture2D( map, vMapUv );
  sampledDiffuseColor.rgb = vrcAdjust( sampledDiffuseColor.rgb );
  diffuseColor *= sampledDiffuseColor;
#else
  diffuseColor.rgb = vrcAdjust( diffuseColor.rgb );
#endif`);
  };
  mat.customProgramCacheKey = () => 'vrcAdjust';
  return u;
}
export function setAdjust(mat, a) {
  const u = mat.userData.adjU; if (!u) return;
  u.vrcAdj.value.set(((a.hue / 360) % 1 + 1) % 1, a.sat, a.bright);
  const c = srgb(a.colz);
  u.vrcColz.value.set(c.r, c.g, c.b, a.amt);
}

const srgb = hex => { const o = {}; new THREE.Color(hex).getRGB(o, THREE.SRGBColorSpace); return o; };

// ---- versão JS (para gravar na textura/cor exportada) ----
function hsv(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 1e-10) { if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4; h /= 6; if (h < 0) h += 1; }
  return [h, mx > 1e-10 ? d / mx : 0, mx];
}
function rgb(h, s, v) {
  const f = n => { const k = (n + h * 6) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return [f(5), f(3), f(1)];
}
function makeFn(a) {
  const hs = ((a.hue / 360) % 1 + 1) % 1, c = srgb(a.colz);
  const lt = Math.max(0.299 * c.r + 0.587 * c.g + 0.114 * c.b, 0.001);
  return (r, g, b) => {
    let [h, s, v] = hsv(r, g, b);
    h = (h + hs) % 1; s = Math.min(1, s * a.sat); v = v * a.bright;
    let [R, G, B] = rgb(h, s, v);
    if (a.amt) {
      const l = 0.299 * R + 0.587 * G + 0.114 * B, k = l / lt;
      R += (Math.min(1, c.r * k) - R) * a.amt; G += (Math.min(1, c.g * k) - G) * a.amt; B += (Math.min(1, c.b * k) - B) * a.amt;
    }
    return [Math.min(1, Math.max(0, R)), Math.min(1, Math.max(0, G)), Math.min(1, Math.max(0, B))];
  };
}
// cor sem textura: a cor vem em linear (THREE.Color), o ajuste é feito em sRGB
export function adjustColor(color, a) {
  const s = color.clone().convertLinearToSRGB();
  const [r, g, b] = makeFn(a)(s.r, s.g, s.b);
  return new THREE.Color(r, g, b).convertSRGBToLinear();
}
// textura: gera uma cópia com o ajuste já aplicado
export function bakeTexture(tex, a) {
  const img = tex.image, w = img.width, h = img.height;
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, w, h), px = d.data, fn = makeFn(a);
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = fn(px[i] / 255, px[i + 1] / 255, px[i + 2] / 255);
    px[i] = r * 255 + 0.5; px[i + 1] = g * 255 + 0.5; px[i + 2] = b * 255 + 0.5;
  }
  ctx.putImageData(d, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.flipY = tex.flipY; t.colorSpace = tex.colorSpace; t.wrapS = tex.wrapS; t.wrapT = tex.wrapT;
  t.repeat.copy(tex.repeat); t.offset.copy(tex.offset); t.name = tex.name;
  t.userData = { ...tex.userData };
  return t;
}
