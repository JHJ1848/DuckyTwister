"""Read a temporary subscription on stdin. Keep only plain SS AEAD node data."""
import ipaddress
import json
import re
import sys
import yaml

def config(raw):
    if len(raw) > 1_600_000:
        raise ValueError()
    nodes = yaml.safe_load(raw)["proxies"]
    selected = []
    seen = set()
    # Prefer geographic diversity without copying remote proxy groups or scripts.
    for label in ["日本|🇯🇵", "新加坡|🇸🇬", "美国|美國|🇺🇸"]:
        count = 0
        for node in nodes:
            if (node.get("type") != "ss" or node.get("cipher") != "aes-256-gcm" or
                    node.get("plugin") or not re.search(label, node.get("name", ""))):
                continue
            server = node["server"]
            try:
                if not ipaddress.ip_address(server).is_global:
                    continue
            except ValueError:
                if not re.fullmatch(r"(?:[A-Za-z0-9-]+\.)+[a-zA-Z]{2,20}",server):
                    continue
            if (server,node["port"]) in seen or not 1 <= node["port"] <= 65535:
                continue
            seen.add((server,node["port"]))
            selected.append(dict(type="ss", name="link"+str(len(selected)), cipher="aes-256-gcm",
                                 server=server,port=node["port"],password=node["password"],udp=False))
            count+=1
            if count==2:
                break
    if not selected:
        raise ValueError()
    return {"port":7890, "allow-lan": True, "bind-address": "*", "ipv6": False,
            "log-level":"silent", "mode":"rule", "proxies":selected,
            "proxy-groups":[{"name":"model","type":"url-test","url":"https://api.openai.com/v1/models",
                             "expected-status":"401","interval":600,"tolerance":100,"lazy":True,
                             "proxies":[n["name"] for n in selected]}],
            "rules":["DOMAIN,api.openai.com,model","MATCH,REJECT"]}

if __name__=="__main__":
    try:
        print(json.dumps(config(sys.stdin.buffer.read(1_600_001)),ensure_ascii=True))
    except Exception:
        sys.exit("Subscription unavailable or no supported endpoints.")
