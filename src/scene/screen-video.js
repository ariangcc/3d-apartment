// A muted video on an asset's screen mesh (e.g. a laptop's 'screen'), replacing its animated logo while it
// plays. Plain <video> + THREE.VideoTexture, no embeds. A page starts it from a hotspot or a click.
//
//   const v = createScreenVideo(screenMesh, { src: '/videos/demo.mp4', onEnd })
//   await v.play()   // → true if it plays; false if the file is missing / cannot play (the logo stays)
//   v.stop()         // pause, free the texture/quad/element, show the logo again
//
// - The <video> is created on the first play() only (preload 'metadata' from then on; nothing is fetched before).
// - Plays once; at the end it stops by itself and the logo comes back (onEnd is called), unless loop: true.
// - Letterboxed: a quad with the video's aspect, fitted inside the screen, emissive like the other screens; the black
//   screen around it is the bars.
// - A missing file (404 / not a video) or a refused play() logs a single console.info per src, never an error.
import * as THREE from 'three';

const reported = new Set();

export function createScreenVideo(screen, { src, brightness = 1, loop = false, onEnd = null, logoName = 'screen-logo' } = {}) {
  let video = null, tex = null, quad = null;
  let token = 0; // invalidates a pending play() when stop() comes first

  function info(why) {
    if (reported.has(src)) return;
    reported.add(src);
    console.info(`[pantalla] vídeo no disponible (${src}): ${why}; se mantiene el logo`);
  }

  function release() {
    if (video) {
      video.onended = null;
      video.pause();
      video.removeAttribute('src');
      video.load(); // drops the decoder and the buffered data
      video = null;
    }
    if (quad) {
      quad.removeFromParent();
      quad.geometry.dispose();
      quad.material.dispose();
      quad = null;
    }
    tex?.dispose();
    tex = null;
    const logo = screen.getObjectByName(logoName);
    if (logo) logo.visible = true;
    screen.userData.sprite?.setLogoVisible?.(true);
  }

  async function play() {
    const my = ++token;
    if (quad) return true;
    video = document.createElement('video');
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.setAttribute('muted', '');
    video.setAttribute('playsinline', '');
    video.loop = loop;
    video.preload = 'metadata';
    video.crossOrigin = 'anonymous';
    const v = video;
    const ok = await new Promise((resolve) => {
      v.addEventListener('loadedmetadata', () => resolve(true), { once: true });
      v.addEventListener('error', () => resolve(false), { once: true });
      v.src = src;
    });
    if (my !== token) return false;
    if (!ok || !v.videoWidth) { info('no se pudo cargar'); release(); return false; }
    try { await v.play(); } catch (err) { if (my === token) { info(err?.name || 'play() rechazado'); release(); } return false; }
    if (my !== token) return false;

    tex = new THREE.VideoTexture(v);
    tex.colorSpace = THREE.SRGBColorSpace;
    const { width: W, height: H } = screen.geometry.parameters;
    const va = v.videoWidth / v.videoHeight;
    const w = va >= W / H ? W : H * va;
    const h = va >= W / H ? W / va : H;
    const mat = new THREE.MeshStandardMaterial({
      color: '#000000', roughness: 0.3, metalness: 0,
      emissive: '#ffffff', emissiveMap: tex, emissiveIntensity: brightness,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    mat.userData.emissive = true;
    quad = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    quad.name = 'screen-video';
    quad.position.z = 0.0003;
    quad.castShadow = quad.receiveShadow = false;
    quad.raycast = () => {}; // clicks go to the laptop itself
    screen.add(quad);
    const logo = screen.getObjectByName(logoName);
    if (logo) logo.visible = false;
    screen.userData.sprite?.setLogoVisible?.(false);
    v.onended = () => { stop(); onEnd?.(); };
    return true;
  }

  function stop() {
    token++;
    release();
  }

  return { play, stop, get playing() { return !!quad; }, src };
}
