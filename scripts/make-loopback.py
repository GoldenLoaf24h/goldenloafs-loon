"""Generate a Loon loopback plugin for one private IPv4 address."""

import argparse
import ipaddress
from pathlib import Path


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("address", type=ipaddress.IPv4Address)
parser.add_argument("-o", "--output", type=Path, default=Path("Local-Loopback-Custom.lpx"))
args = parser.parse_args()

private_networks = tuple(map(ipaddress.IPv4Network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
if not any(args.address in network for network in private_networks):
    parser.error("choose an unused private IPv4 address (RFC 1918)")

template = Path(__file__).resolve().parents[1] / "plugins" / "Local-Loopback.lpx"
text = template.read_text(encoding="utf-8")
text = text.replace("10.7.0.1", str(args.address))
with args.output.open("x", encoding="utf-8", newline="\n") as file:
    file.write(text)
print(args.output)
