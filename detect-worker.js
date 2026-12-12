// 머리 검출 모델을 화면과 따로(웹 워커) 돌리는 파일.
// 사진 데이터는 이 휴대폰 안에서만 다루고, 어디로도 보내지 않는다.
importScripts('ort/ort.wasm.min.js');

ort.env.wasm.wasmPaths = new URL('ort/', self.location.href).href;
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';

let session = null;
let inputName = 'images';
let outputName = 'output0';

async function loadModel(bytes) {
  session = await ort.InferenceSession.create(new Uint8Array(bytes), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  inputName = session.inputNames[0];
  outputName = session.outputNames[0];
}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'init') {
      if (!session) await loadModel(m.model);
      postMessage({ type: 'ready' });
    } else if (m.type === 'run') {
      const t = new ort.Tensor('float32', m.data, [1, 3, m.size, m.size]);
      const out = await session.run({ [inputName]: t });
      const o = out[outputName];
      const data = new Float32Array(o.data);
      postMessage({ type: 'out', id: m.id, data, dims: o.dims }, [data.buffer]);
    }
  } catch (err) {
    postMessage({ type: 'error', id: m.id, message: String((err && err.message) || err) });
  }
};
