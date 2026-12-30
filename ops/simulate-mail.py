"""Send the actual Ducky Twister mail template to a one-use loopback SMTP sink.

Python 3.10+ standard library only. No SMTP login, no real verification code,
no external delivery. The only private field consulted is SMTP_FROM.
"""
import argparse
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from email.utils import format_datetime, formataddr
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import secrets
import smtplib
import socketserver
import tempfile
import threading

ROOT = Path(__file__).resolve().parents[1]
LOOPBACK = "127.0.0.1"
RECIPIENT = "preview@example.org"


class LocalMailbox(socketserver.StreamRequestHandler):
    """Small single-recipient SMTP test fixture. Never relay or accept credentials."""

    def handle(self):
        self.connection.settimeout(5)
        self.wfile.write(b"220 localhost Ducky Twister preview\r\n")
        sender, recipient = False, False
        for _ in range(12):
            line = self.rfile.readline(1024)
            if not line:
                return
            command = line.strip().lower()
            if command.startswith((b"ehlo ", b"helo ")):
                answer = b"250 localhost"
            elif command == b"mail from:<" + self.server.sender.lower().encode("ascii") + b">":
                sender, recipient = True, False
                answer = b"250 sender OK"
            elif sender and command == b"rcpt to:<" + RECIPIENT.encode("ascii") + b">":
                recipient = True
                answer = b"250 recipient OK"
            elif recipient and command == b"data":
                self.wfile.write(b"354 End with a single dot\r\n")
                raw = bytearray()
                while len(raw) < 65536:
                    line = self.rfile.readline(2048)
                    if not line:
                        return
                    if line == b".\r\n":
                        self.server.captured = bytes(raw)
                        break
                    raw.extend(line[1:] if line.startswith(b"..") else line)
                else:
                    return
                answer = b"250 received locally"
                sender, recipient = False, False
            elif command == b"quit":
                self.wfile.write(b"221 closing\r\n")
                return
            else:
                answer = b"550 unsupported test command"
            self.wfile.write(answer + b"\r\n")


def sender_address():
    filename = ROOT / "private/qq-mail.env"
    if filename.is_file():
        with filename.open(encoding="utf-8-sig") as config:
            for line in config:
                if line.startswith("SMTP_FROM="):
                    address = line.partition("=")[2].strip()
                    if re.fullmatch(r"[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}", address, flags=re.ASCII):
                        return address
                    break
    return "ducky@example.org"


def simulate(kind, template, directory):
    sender = sender_address()
    title = template["purposes"][kind]
    # This random value never enters the application's verification database.
    code = f"{secrets.randbelow(1_000_000):06}"
    message = EmailMessage(policy=policy.SMTP)
    message["From"] = formataddr((template["brand"], sender))
    message["To"] = RECIPIENT
    message["Subject"] = template["subject"].format(purpose=title)
    message["Date"] = format_datetime(datetime.now(timezone.utc))
    message["X-Ducky-Preview"] = "loopback-only"
    body = template["text"].format(purpose=title, code=code)
    message.set_content(body, charset="utf-8")
    with socketserver.TCPServer((LOOPBACK, 0), LocalMailbox) as box:
        box.timeout = 7
        box.sender, box.captured = sender, None
        worker = threading.Thread(target=box.handle_request, daemon=True)
        worker.start()
        with smtplib.SMTP(LOOPBACK, box.server_address[1], local_hostname="localhost", timeout=5) as client:
            refused = client.send_message(message, from_addr=sender, to_addrs=[RECIPIENT])
        worker.join(timeout=6)
        if worker.is_alive() or refused or not box.captured:
            raise RuntimeError("本机测试邮件未送达")
    saved = BytesParser(policy=policy.default).parsebytes(box.captured)
    if (saved["From"].addresses[0].addr_spec != sender or saved["To"].addresses[0].addr_spec != RECIPIENT
            or saved["Subject"] != message["Subject"] or saved.get_content().replace("\r\n", "\n").strip() != body
            or saved.get("Bcc") or saved.get("Cc") or code not in body or "5 分钟" not in body):
        raise RuntimeError("邮件内容或收发件人校验失败")
    path = directory / (kind + ".eml")
    with path.open("xb") as out:
        out.write(box.captured)
    print(f"{title}邮件校验通过  {path.name}")


def main():
    parser = argparse.ArgumentParser(description="本机 SMTP 模拟，不连接外部服务器")
    parser.add_argument("--purpose", choices=["all", "register", "reset", "bind"], default="all")
    args = parser.parse_args()
    os.umask(0o077)
    folder = ROOT / "private/smtp-preview"
    folder.mkdir(parents=True, mode=0o700, exist_ok=True)
    directory = Path(tempfile.mkdtemp(prefix="run-", dir=folder))
    template = json.loads((ROOT / "server/mail-template.json").read_text(encoding="utf-8"))
    for kind in (template["purposes"] if args.purpose == "all" else [args.purpose]):
        simulate(kind, template, directory)
    print(f"收件箱 {directory.relative_to(ROOT)}  仅测试，验证码无效，未连接公网")


if __name__ == "__main__":
    main()
