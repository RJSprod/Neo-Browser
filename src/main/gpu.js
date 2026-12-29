'use strict';

const { app } = require('electron');

const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|basic render|warp/i;

/** Must run before the app is ready. */
function keepAccelerationOn(graphicsCard) {
  const cl = app.commandLine;
  // Remote Desktop's display driver is on Chromium's "use software instead" list.
  cl.appendSwitch('ignore-gpu-blocklist');
  // Normally Windows picks the card, as in other browsers. The fastest one is
  // often full of a model, and then every resize waits for its memory.
  if (graphicsCard === 'fastest') cl.appendSwitch('force_high_performance_gpu');
  cl.appendSwitch('enable-gpu-rasterization');
  // Connecting or disconnecting a remote session can reset the graphics device.
  // Normally a few resets make Chromium give up and use software until restart.
  cl.appendSwitch('disable-gpu-process-crash-limit');
  // Windows reports the window as covered while a session is disconnected, which
  // can leave it blank after reconnecting.
  cl.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
}

// Chromium's own status can say "enabled" with no graphics card behind it, so
// ask a page what is really doing the drawing.
const PROBE = `(() => {
  const gl = document.createElement('canvas').getContext('webgl');
  if (!gl) return '';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '';
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return name;
})()`;

async function readGpu(contents) {
  const features = app.getGPUFeatureStatus();
  const renderer = await contents.executeJavaScript(PROBE).catch(() => '');
  return {
    on: isAccelerated(features, renderer),
    renderer: cleanRendererName(renderer),
    remote: /^rdp/i.test(process.env.SESSIONNAME || ''),
    features: {
      Compositing: features.gpu_compositing,
      Rasterization: features.rasterization,
      WebGL: features.webgl,
      'Video decoding': features.video_decode,
    },
  };
}

function isAccelerated(features, renderer) {
  return String(features.gpu_compositing || '').startsWith('enabled')
    && Boolean(renderer) && !SOFTWARE_RENDERER.test(renderer);
}

// "ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 (0x00002684) Direct3D11 vs_5_0 ps_5_0, D3D11)"
function cleanRendererName(raw) {
  const m = /^ANGLE \([^,]+, (.+?)(?: \(0x[0-9a-f]+\))?(?: Direct3D.*)?, [^,]*\)$/i.exec(raw);
  return m ? m[1] : raw;
}

module.exports = { keepAccelerationOn, readGpu, cleanRendererName, isAccelerated };
