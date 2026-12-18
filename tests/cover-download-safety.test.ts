import test from 'node:test';
import assert from 'node:assert/strict';
import {
    BoundedBody,
    MAX_COVER_BYTES,
    contentLengthOf,
    headerString,
    isAcceptableImageContentType,
    isPublicHttpUrl,
} from '../electron/server/assistant/lib/httpSafety';

const accepts = (url: unknown): boolean => isPublicHttpUrl(url);

test('1. 公网 http/https 图片地址全部放行（不误伤正常封面/头像/预览）', () => {
    const allowed = [
        'https://www.javbus.com/pics/cover/8q2b_b.jpg',
        'https://www.javbus.com/pics/cover/8q2b_b.jpg?v=2',
        'https://c0.jdbstatic.com/covers/ab/abcdef.jpg',
        'https://pics.dmm.co.jp/mono/movie/adult/abc/abcpl.jpg',
        'https://jav.wine/data/cover/abc.jpg',
        'https://cdn.example.com/avatars/a.webp',
        'http://example.com/cover.png',
        'https://local.example/keep.jpg',
        'https://ex.test/cover.jpg',
        'https://www.javbus.com:443/pics/cover/a.jpg',
        // 公网 IPv4 字面量与边界外地址
        'https://8.8.8.8/a.jpg',
        'https://172.15.255.255/a.jpg',
        'https://172.32.0.1/a.jpg',
        'https://192.169.1.1/a.jpg',
        'https://11.0.0.1/a.jpg',
        'https://100.63.255.255/a.jpg',
        'https://100.128.0.1/a.jpg',
        'https://169.255.0.1/a.jpg',
        'https://128.0.0.1/a.jpg',
        // 公网 IPv6 字面量（含 IPv4 映射到公网）
        'https://[2606:4700:4700::1111]/a.jpg',
        'https://[2001:4860:4860::8888]/a.jpg',
        'https://[::ffff:8.8.8.8]/a.jpg',
    ];
    for (const url of allowed) assert.equal(accepts(url), true, `应放行: ${url}`);
});

test('2. 非 http/https 与畸形地址拒绝', () => {
    const rejected: unknown[] = [
        '',
        '   ',
        null,
        undefined,
        123,
        {},
        '/relative/cover.jpg',
        '//example.com/a.jpg',
        'data:image/jpeg;base64,/9j/4AAQ',
        'blob:https://example.com/1234',
        'file:///C:/cover.jpg',
        'ftp://example.com/a.jpg',
        'javascript:alert(1)',
        'ws://example.com/a.jpg',
        'http://',
        'not a url',
    ];
    for (const url of rejected) assert.equal(accepts(url), false, `应拒绝: ${String(url)}`);
});

test('3. 本机/内网主机名拒绝', () => {
    const rejected = [
        'http://localhost/a.jpg',
        'http://LOCALHOST:8080/a.jpg',
        'https://localhost./a.jpg',
        'http://foo.localhost/a.jpg',
        'http://app.local/a.jpg',
        'http://router/a.jpg',
        'http://nas:5000/a.jpg',
        'http://metadata.google.internal/computeMetadata/v1/',
        'http://printer.localdomain/a.jpg',
        'http://host.home.arpa/a.jpg',
    ];
    for (const url of rejected) assert.equal(accepts(url), false, `应拒绝: ${url}`);
});

test('4. IPv4 回环/私网/链路本地/CGNAT/保留段拒绝', () => {
    const rejected = [
        'http://127.0.0.1/a.jpg',
        'http://127.255.255.255/a.jpg',
        'http://10.0.0.1/a.jpg',
        'http://10.255.255.255/a.jpg',
        'http://172.16.0.1/a.jpg',
        'http://172.31.255.255/a.jpg',
        'http://192.168.0.1/a.jpg',
        'http://192.168.255.255/a.jpg',
        'http://169.254.169.254/latest/meta-data/',
        'http://0.0.0.0/a.jpg',
        'http://0.1.2.3/a.jpg',
        'http://100.64.0.1/a.jpg',
        'http://100.127.255.255/a.jpg',
        'http://192.0.0.1/a.jpg',
        'http://192.0.2.1/a.jpg',
        'http://192.88.99.1/a.jpg',
        'http://198.18.0.1/a.jpg',
        'http://198.19.255.255/a.jpg',
        'http://198.51.100.1/a.jpg',
        'http://203.0.113.1/a.jpg',
        'http://224.0.0.1/a.jpg',
        'http://240.0.0.1/a.jpg',
        'http://255.255.255.255/a.jpg',
    ];
    for (const url of rejected) assert.equal(accepts(url), false, `应拒绝: ${url}`);
});

test('5. 整数/十六进制/八进制/简写 IPv4 变体拒绝（URL 规范化后仍是私网）', () => {
    const rejected = [
        'http://2130706433/a.jpg',       // 127.0.0.1
        'http://0x7f000001/a.jpg',
        'http://0177.0.0.1/a.jpg',
        'http://127.1/a.jpg',
        'http://0x7f.0.0.1/a.jpg',
        'http://127.000.000.001/a.jpg',
        'http://3232235777/a.jpg',       // 192.168.1.1
        'http://0xc0a80101/a.jpg',
        'http://2852039166/a.jpg',       // 169.254.169.254
        'http://0/a.jpg',
        'http://0x0/a.jpg',
    ];
    for (const url of rejected) assert.equal(accepts(url), false, `应拒绝: ${url}`);
});

test('6. IPv6 回环/ULA/链路本地/组播/映射私网/内嵌私网拒绝', () => {
    const rejected = [
        'http://[::1]/a.jpg',
        'http://[0:0:0:0:0:0:0:1]/a.jpg',
        'http://[::]/a.jpg',
        'http://[::ffff:127.0.0.1]/a.jpg',
        'http://[::ffff:192.168.1.1]/a.jpg',
        'http://[::ffff:169.254.169.254]/a.jpg',
        'http://[::ffff:10.0.0.1]/a.jpg',
        'http://[::127.0.0.1]/a.jpg',
        'http://[fc00::1]/a.jpg',
        'http://[fd12:3456::1]/a.jpg',
        'http://[fe80::1]/a.jpg',
        'http://[fec0::1]/a.jpg',
        'http://[ff02::1]/a.jpg',
        'http://[64:ff9b::7f00:1]/a.jpg',
        'http://[64:ff9b::a00:1]/a.jpg',
        'http://[2002:7f00:1::]/a.jpg',
        'http://[2002:c0a8:101::]/a.jpg',
        'http://[2001:db8::1]/a.jpg',
        'http://[2001::1]/a.jpg',
        'http://[100::1]/a.jpg',
    ];
    for (const url of rejected) assert.equal(accepts(url), false, `应拒绝: ${url}`);
});

test('7. Content-Type 预检：图片/未知/octet-stream 放行，HTML/JSON/文本拒绝', () => {
    for (const ct of [
        'image/jpeg',
        'image/png',
        'image/webp; charset=binary',
        'IMAGE/JPEG',
        'image/svg+xml',
        'application/octet-stream',
        'binary/octet-stream',
        undefined,
        null,
        '',
        '   ',
    ]) {
        assert.equal(isAcceptableImageContentType(ct), true, `应放行: ${String(ct)}`);
    }
    for (const ct of [
        'text/html',
        'text/html; charset=utf-8',
        'text/plain',
        'application/json',
        'application/xhtml+xml',
        'image/',
        'image',
        'text/javascript',
    ]) {
        assert.equal(isAcceptableImageContentType(ct), false, `应拒绝: ${ct}`);
    }
    assert.equal(isAcceptableImageContentType(['image/jpeg', 'text/plain']), true);
    assert.equal(isAcceptableImageContentType(['text/html', 'image/jpeg']), false);
});

test('8. Content-Length 解析与 header 取值', () => {
    assert.equal(contentLengthOf('123'), 123);
    assert.equal(contentLengthOf(' 456 '), 456);
    assert.equal(contentLengthOf(['789', '1']), 789);
    assert.equal(contentLengthOf(1024), 1024);
    assert.equal(contentLengthOf(''), null);
    assert.equal(contentLengthOf('-1'), null);
    assert.equal(contentLengthOf('12abc'), null);
    assert.equal(contentLengthOf('1.5'), null);
    assert.equal(contentLengthOf('999999999999999999999999'), null);
    assert.equal(contentLengthOf(undefined), null);

    assert.equal(headerString('image/jpeg'), 'image/jpeg');
    assert.equal(headerString(['image/jpeg; x=1', 'text/plain']), 'image/jpeg; x=1');
    assert.equal(headerString('   '), null);
    assert.equal(headerString(undefined), null);
});

test('9. BoundedBody：累计到上限放行，超限 chunk 不入组且 bytes 不增长', () => {
    assert.equal(MAX_COVER_BYTES, 16 * 1024 * 1024);
    assert.ok(contentLengthOf(String(MAX_COVER_BYTES + 1))! > MAX_COVER_BYTES);

    const body = new BoundedBody(10);
    assert.equal(body.push(Buffer.from('abcd')), true);
    assert.equal(body.bytes, 4);
    assert.equal(body.push(Buffer.from('efghij')), true);
    assert.equal(body.bytes, 10);
    // 恰好在边界：再来 1 字节即超限，必须拒绝且不保留
    assert.equal(body.push(Buffer.from('x')), false);
    assert.equal(body.bytes, 10);
    assert.equal(body.push(Buffer.alloc(0)), true);
    assert.equal(body.toBuffer().toString(), 'abcdefghij');

    const single = new BoundedBody(4);
    assert.equal(single.push(Buffer.from('12345')), false);
    assert.equal(single.bytes, 0);
    assert.equal(single.toBuffer().length, 0);

    // 真实上限：1 MiB × 16 整到达上限，再 1 字节拒绝
    const real = new BoundedBody(MAX_COVER_BYTES);
    const mb = Buffer.alloc(1024 * 1024, 0xab);
    for (let i = 0; i < 16; i++) assert.equal(real.push(mb), true);
    assert.equal(real.bytes, MAX_COVER_BYTES);
    assert.equal(real.push(Buffer.from([0])), false);
    assert.equal(real.bytes, MAX_COVER_BYTES);
    assert.equal(real.toBuffer().length, MAX_COVER_BYTES);
});
