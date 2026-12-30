"""Interactive local setup. Only the user enters the QQ Mail application code.

Never takes credentials on the command line or from the clipboard automatically.
No outbound messages. Authenticate once, over implicit TLS, on an explicit click.
"""
import os
from pathlib import Path
from queue import Empty, Queue
import re
import smtplib
import ssl
from threading import Thread
import tkinter as tk
import webbrowser

CONFIG = Path(__file__).resolve().parents[1] / "private/qq-mail.env"
DEFAULT = "#11795e"
BACKGROUND = "#ffffff"
FONT = "Microsoft YaHei UI"


def load_settings():
    if CONFIG.is_symlink() or not CONFIG.is_file():
        return None
    with CONFIG.open(encoding="utf-8-sig") as source:
        fields = dict(line.rstrip().split("=", 1) for line in source
                      if "=" in line and not line.lstrip().startswith("#") and not line.startswith("SMTP_PASS="))
    account = fields.get("SMTP_FROM", "")
    if fields.get("SMTP_USER") != account or not re.fullmatch(r"[\w.+-]+@qq\.com", account, re.ASCII | re.I):
        return None
    if fields.get("SMTP_HOST") != "smtp.qq.com" or fields.get("SMTP_PORT") != "465":
        return None
    return account


def verify(account, code, replies):
    try:
        context = ssl.create_default_context()
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        with smtplib.SMTP_SSL("smtp.qq.com", 465, context=context, timeout=14,
                              local_hostname="localhost") as sender:
            sender.login(account, code)
    except smtplib.SMTPAuthenticationError:
        replies.put((False, "授权码未通过验证。请确认来自当前 QQ 邮箱，并重新生成。"))
        return
    except Exception:
        replies.put((False, "暂时连不上 QQ 邮箱，请检查网络后再验证。"))
        return
    try:
        if load_settings() != account:
            raise OSError()
        # Update the already ACL-restricted file in place to preserve its ACL.
        with CONFIG.open("r+", encoding="utf-8", newline="\n") as target:
            new, count = re.subn(r"(?m)^SMTP_PASS=[^\n]*$", "SMTP_PASS=" + code, target.read())
            if count != 1:
                raise OSError()
            target.seek(0)
            target.write(new)
            target.truncate()
            target.flush()
            os.fsync(target.fileno())
        replies.put((True, "验证成功，已保存到本机私有配置。可以关闭窗口并回复“已填好”。"))
    except Exception:
        replies.put((False, "验证成功，但本机配置无法保存。请检查文件访问权限。"))


def main():
    account = load_settings()
    root = tk.Tk()
    root.title("Ducky Twister · QQ 邮箱发信设置")
    root.configure(bg=BACKGROUND)
    root.resizable(False, False)
    column = tk.Frame(root, bg=BACKGROUND, padx=28, pady=22)
    column.pack(fill="both", expand=True)

    def note(text, size=10, color="#46545a", weight="normal", bottom=8):
        line = tk.Label(column, text=text, bg=BACKGROUND, fg=color, anchor="w", justify="left",
                        wraplength=460, font=(FONT, size, weight))
        line.pack(fill="x", pady=(0, bottom))
        return line

    note("Ducky Twister", 11, DEFAULT, "bold", 4)
    note("连接 QQ 邮箱", 18, "#192727", "bold", 8)
    if not account:
        note("未找到预设的 QQ 发件邮箱，请检查本机私有配置。")
        return root.mainloop()
    note("发件人  " + account[:2] + "••••" + account.split("@")[0][-2:] + "@qq.com", bottom=14)
    note("1   打开 QQ 邮箱网页版，进入「设置 → 账号与安全 → 安全设置」。")
    note("2   找到 POP3 / IMAP / SMTP 服务，通过本人验证并生成授权码。")
    note("3   把 16 位授权码粘贴到下方。请勿输入 QQ 登录密码。")
    entry = tk.Entry(column, show="●", font=("Consolas", 15), bg="#eef5f2", bd=0,
                     highlightthickness=1, highlightbackground="#d2dfda", highlightcolor=DEFAULT, width=34)
    entry.pack(fill="x", ipady=8, pady=(6, 6))
    status = note("只验证发信登录。本次不会发送邮件。", size=9, bottom=13)
    buttons = tk.Frame(column, bg=BACKGROUND)
    buttons.pack(fill="x")
    replies = Queue()
    running = False

    def finish():
        nonlocal running
        try:
            ok, message = replies.get_nowait()
        except Empty:
            root.after(150, finish)
            return
        running = False
        status.configure(text=message, fg=DEFAULT if ok else "#a23e3e")
        entry.configure(state="disabled" if ok else "normal")
        save.configure(state="normal", text="完成" if ok else "验证并保存")
        if ok:
            save.configure(command=root.destroy)
            root.unbind("<Return>")
        else:
            entry.focus_set()

    def submit(*_):
        nonlocal running
        if running:
            return
        code = entry.get().strip().replace(" ", "")
        entry.delete(0, "end")
        if not re.fullmatch(r"[a-zA-Z]{16}", code):
            status.configure(text="需要 16 位英文字母授权码。请勿填写账号密码或短信验证码。", fg="#a23e3e")
            entry.focus_set()
            return
        running = True
        entry.configure(state="disabled")
        save.configure(state="disabled", text="正在验证")
        status.configure(text="正在通过加密连接验证 QQ 邮箱…", fg=DEFAULT)
        Thread(target=verify, args=(account, code, replies), daemon=True).start()
        root.after(150, finish)

    def action(label, command, bright=False):
        return tk.Button(buttons, text=label, command=command, bg=DEFAULT if bright else "#eef5f2",
                         fg="white" if bright else DEFAULT, font=(FONT, 10, "bold"),
                         padx=15, pady=8, bd=0, cursor="hand2")
    action("打开 QQ 邮箱", lambda: webbrowser.open_new_tab("https://mail.qq.com/")).pack(side="left")
    save = action("验证并保存", submit, True)
    save.pack(side="right")
    root.bind("<Return>", submit)
    root.protocol("WM_DELETE_WINDOW", lambda: None if running else root.destroy())
    root.update_idletasks()
    x = max(0, (root.winfo_screenwidth() - root.winfo_reqwidth()) // 2)
    y = max(0, (root.winfo_screenheight() - root.winfo_reqheight()) // 2)
    root.geometry(f"+{x}+{y}")
    entry.focus_set()
    root.mainloop()


if __name__ == "__main__":
    main()
