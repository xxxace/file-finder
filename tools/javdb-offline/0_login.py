#!/usr/bin/env python3
"""
步骤 0：手动登录 javdb，导出登录态 Cookie（验证码只有真人能过，所以只做"你登我看"）。

关键设计（2026-11-30 踩过坑后改的）：
- **持久化浏览器配置** `.browser-profile/`（gitignore）：登录态落在磁盘上，
  你随手关窗口也不丢；下次跑本脚本若还在登录态，直接导出 cookie 就退出。
- 登录检测到就把 cookie 写进 `javdb-cookie.txt`，之后**继续每 2 秒重写**（cookie 会被刷新），
  所以你登完立刻关窗口也来得及。
- 不存账号密码：只存登录后的 Cookie。
"""
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

LOGIN_URL = "https://javdb.com/login"
COOKIE_FILE = Path(__file__).with_name("javdb-cookie.txt")
PROFILE_DIR = Path(__file__).with_name(".browser-profile")
SESSION_HINTS = ("session", "_jdb")
MAX_WAIT_SEC = 900


def is_logged_in(ctx) -> bool:
    try:
        cookies = ctx.cookies()
    except Exception:
        return False
    return any(any(h in c["name"].lower() for h in SESSION_HINTS) and c.get("value") for c in cookies)


def dump_cookie(ctx) -> int:
    try:
        cookies = ctx.cookies()
    except Exception:
        return -1
        # 窗口已关
    header = "; ".join(f"{c['name']}={c['value']}" for c in cookies if c.get("value"))
    if header:
        COOKIE_FILE.write_text(header, encoding="utf-8")
    return len(cookies)


def main() -> None:
    PROFILE_DIR.mkdir(exist_ok=True)
    print("=" * 64)
    print("javdb 手动登录（一次性；登录态存磁盘，关窗口不丢）")
    print("1) 若已登录 → 直接导出 Cookie 退出")
    print("2) 否则窗口里点 Sign in，输账号密码 + 过验证码")
    print(f"3) 检测到登录立刻写 {COOKIE_FILE.name}，之后可随手关窗口")
    print("=" * 64)

    with sync_playwright() as p:
        browser = None
        for channel in ("chrome", "msedge"):
            try:
                ctx = p.chromium.launch_persistent_context(
                    user_data_dir=str(PROFILE_DIR),
                    channel=channel,
                    headless=False,
                    locale="en-US",
                )
                browser = channel
                print(f"[浏览器] 已启动本机 {channel}（配置目录 {PROFILE_DIR.name}/）")
                break
            except Exception as e:
                print(f"[浏览器] {channel} 启动失败: {e}")
        if browser is None:
            raise SystemExit("Chrome / Edge 都启动不了")

        try:
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            page.goto(LOGIN_URL, wait_until="domcontentloaded")
            page.bring_to_front()
        except Exception as e:
            print(f"[提示] 打开登录页失败: {e}")

        saved = -1
        start = time.time()
        while time.time() - start < MAX_WAIT_SEC:
            if is_logged_in(ctx):
                n = dump_cookie(ctx)
                if n >= 0:
                    if saved < 0:
                        print(f"[完成] 已检测到登录，保存 {n} 个 cookie -> {COOKIE_FILE.name}")
                    saved = n
            elif saved >= 0:
                print("[完成] 窗口已关闭，Cookie 已落盘，退出")
                break
            time.sleep(2)

        if saved < 0:
            try:
                ctx.close()
            except Exception:
                pass
            raise SystemExit("等待超时：没检测到登录，重跑本脚本再试")

        try:
            ctx.close()
        except Exception:
            pass
        print(f"[完成] 可直接跑 2_scrape_javdb.py（自动读 {COOKIE_FILE.name}）")


if __name__ == "__main__":
    main()
