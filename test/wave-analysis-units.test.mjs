import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
const kindsStart = source.indexOf("    const WAVE_VIEW_KINDS");
const kindsEnd = source.indexOf("    const WAVE_DEFAULTS", kindsStart);
const helpersStart = source.indexOf("    /* 频域：基-2 迭代 FFT");
const helpersEnd = source.indexOf('    if (typeof window !== "undefined") {\n      window.__waveAnalysis', helpersStart);
assert.ok(kindsStart > 0 && kindsEnd > kindsStart && helpersStart > 0 && helpersEnd > helpersStart, "client.js 应包含波形分析辅助函数");
const helpers = new Function(
  source.slice(kindsStart, kindsEnd) +
    source.slice(helpersStart, helpersEnd) +
    "\nreturn { WAVE_VIEW_KINDS, waveViewLabel, waveFft, waveHistogram, waveBarSeries };",
)();

test("S439：通道图形种类包含波形/条形图/直方图/频域", () => {
  assert.deepEqual(
    helpers.WAVE_VIEW_KINDS.map((item) => item.label),
    ["波形", "条形图", "直方图", "频域"],
  );
  assert.equal(helpers.waveViewLabel("wave"), "波形");
  assert.equal(helpers.waveViewLabel("bar"), "条形图");
  assert.equal(helpers.waveViewLabel("histogram"), "直方图");
  assert.equal(helpers.waveViewLabel("spectrum"), "频域");
  assert.equal(helpers.waveViewLabel("unknown"), "波形");
});

test("S439：频域 FFT 在 1 kHz 正弦上给出 1 kHz 峰值与正确幅度", () => {
  const sampleRate = 8000;
  const size = 1024;
  const samples = [];
  for (let i = 0; i < size; i += 1) samples.push(2 * Math.sin((2 * Math.PI * 1000 * i) / sampleRate));
  const spectrum = helpers.waveFft(samples, sampleRate, { maxSize: 1024, window: "hann" });
  assert.equal(spectrum.size, 1024);
  assert.equal(spectrum.frequencies.length, 513);
  assert.equal(spectrum.sampleRate, sampleRate);
  let peakIndex = 0;
  for (let i = 1; i < spectrum.magnitudes.length; i += 1) {
    if (spectrum.magnitudes[i] > spectrum.magnitudes[peakIndex]) peakIndex = i;
  }
  assert.ok(Math.abs(spectrum.frequencies[peakIndex] - 1000) <= spectrum.sampleRate / spectrum.size, "峰值频率应落在 1 kHz 附近");
  assert.ok(Math.abs(spectrum.magnitudes[peakIndex] - 2) < 0.1, "单边幅度应接近正弦幅度 2，实际 " + String(spectrum.magnitudes[peakIndex]));
  assert.equal(helpers.waveFft([1, 2], sampleRate).magnitudes.length, 0, "少于 4 点不出假频谱");
});

test("S439：直方图分箱计数正确，常量数据自动扩边", () => {
  const histogram = helpers.waveHistogram([[0, 0, 1, 2, 3, 3], [1, 1, 1]], 3);
  assert.equal(histogram.bins, 3);
  assert.equal(histogram.min, 0);
  assert.equal(histogram.max, 3);
  assert.deepEqual(histogram.counts[0], [2, 1, 3]);
  assert.deepEqual(histogram.counts[1], [0, 3, 0]);
  const constant = helpers.waveHistogram([[5, 5, 5]], 8);
  assert.ok(constant.min < 5 && constant.max > 5, "常量分布不能落到零宽箱");
  assert.equal(constant.counts[0].reduce((sum, value) => sum + value, 0), 3);
});

test("S439：条形图按时间分桶并支持平均/最大/最小聚合", () => {
  const rows = [[0, 1], [100, 3], [200, 5], [300, 7]];
  const mean = helpers.waveBarSeries(rows, [0], 2, "mean");
  assert.deepEqual(mean.series[0], [2, 6]);
  assert.deepEqual(helpers.waveBarSeries(rows, [0], 2, "max").series[0], [3, 7]);
  assert.deepEqual(helpers.waveBarSeries(rows, [0], 2, "min").series[0], [1, 5]);
  const sparse = helpers.waveBarSeries([[0, 5], [1000, 9]], [0], 4, "mean");
  assert.equal(sparse.series[0][1], null, "空桶不伪造 0");
});

test("S439：通道页包含三种新图形与对应设置项", () => {
  for (const text of [
    'value: "bar", label: "条形图"',
    'value: "histogram", label: "直方图"',
    'value: "spectrum", label: "频域"',
    '"分桶数"',
    '"聚合"',
    '"分箱数"',
    '"FFT 点数"',
    '"窗函数"',
    '"幅度单位"',
    "window.__waveAnalysis",
    "barBuckets: 32",
    "barAggregate: \"mean\"",
    "fftSize: 1024",
    "fftWindow: \"hann\"",
    "spectrumDb: false",
  ]) {
    assert.ok(source.includes(text), "client.js 缺少 UI 约定：" + text);
  }
  assert.ok(source.includes('waveViewLabel(view.kind) + " · "'), "工具栏提示应显示当前图形种类");
});

test("S440：条形图、直方图、频域都能引用到对话，芯片标签按图形种类显示", () => {
  assert.ok(source.includes("function waveQuoteChipLabel(kind, origin, from, to)"), "引用芯片标签要接收图形种类");
  assert.ok(source.includes("const nonTimeQuote = view.kind !== \"wave\" && view.kind !== \"bar\";"), "直方图/频域使用当前窗口直接引用");
  assert.ok(source.includes("if (nonTimeQuote) {"), "引用按钮要处理直方图/频域");
  assert.ok(!source.includes("view.kind !== \"wave\" && view.kind !== \"bar\"\n            ? null"), "引用按钮不能再对直方图/频域隐藏");
  assert.ok(source.includes("name: waveQuoteChipLabel(kind, origin, a, b)"), "芯片名称要带当前图形种类");
  assert.ok(source.includes("图（同一时间窗的时域波形）："), "非波形引用明确标注附带时域图");
  assert.ok(source.includes("running: value.opened === true || value.running === true || value.started === true,"), "RTT 启动响应 started=true 也要显示为已打开");
});
