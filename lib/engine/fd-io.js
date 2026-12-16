import { readSync } from "node:fs";
/** 从 fd 的指定位置读满 length 字节；短读返回实际读到的（调用方判错）。 */
export function readFdAt(fd, position, length) {
    const out = Buffer.allocUnsafe(length);
    let done = 0;
    while (done < length) {
        const n = readSync(fd, out, done, length - done, position + done);
        if (n <= 0)
            break;
        done += n;
    }
    return done === length ? out : out.subarray(0, done);
}
