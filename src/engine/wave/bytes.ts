/**
 * 波形解码器共用的小字节工具：binary / frame 两个解码器各一份的 concat 与 decodeFloats 合并到这里。
 */

/** 拼两段字节；左段为空时返回右段的拷贝。 */
export function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  if (left.length === 0) return right.slice();
  const out = new Uint8Array(left.length + right.length);
  out.set(left, 0);
  out.set(right, left.length);
  return out;
}

/** 小端 float32 解码：从 start 起读 length 字节（length 由调用方保证是 4 的倍数）。 */
export function decodeFloat32s(data: Uint8Array, start: number, length: number): number[] {
  const view = new DataView(data.buffer, data.byteOffset + start, length);
  const out: number[] = [];
  for (let offset = 0; offset < length; offset += 4) out.push(view.getFloat32(offset, true));
  return out;
}
