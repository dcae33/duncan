# The console from a phone at home

The console, `serve`, normally listens on this machine only. With one setting it also answers your phone and your other devices on your home network, so you can start sessions, allow or refuse their steps and answer their questions from the sofa. This guide goes from nothing to a paired phone. It is written for the person who administers the machine. How sessions work is in [`host-sessions.md`](host-sessions.md).

**Not tried on a real phone yet.** Everything here about what a phone does (trusting a certificate, pairing, waking up) and the Windows steps of the WSL section has been checked only on the machine itself. The lines marked "not tried" say which.

## What this opens, and what it does not

It opens one encrypted address, on the one network address you name, to devices whose own address is a private one of that network. Everything there asks for a paired device: each page, read and button. A device that is not paired gets one page, where a code is typed, and that page names no person, project or session.

It does not open anything to the internet, it needs no account anywhere and no third party sits between your phone and the machine. Without the setting nothing changes.

Whoever is paired can start sessions that write your files. Treat a paired phone like an unlocked terminal.

## 1. A certificate of your own

The phone and the host talk only over TLS, so the host needs a certificate that your devices trust. The engine neither makes nor fetches one. Make, with `openssl`, a small certificate authority of your own and one certificate for the host that the authority signs.

First give the machine a fixed address in your router, and a name that leads to it. The name stands in the certificate and anybody on your network can read it there, so choose one that says nothing of you. Here it is `host.home.arpa`: put yours in its place, everywhere it stands. Type the commands in a terminal of your own, all in one folder outside the install:

```sh
umask 077
mkdir -p ~/home-certificate && cd ~/home-certificate
```

**The authority**, good for ten years. It asks for a passphrase: take a long one and keep it apart from the key. The name constraints let it vouch for the one name and for no address, so it cannot stand in for your bank:

```sh
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -aes256 -out authority.key
openssl req -x509 -new -key authority.key -sha256 -days 3650 -subj "/CN=Home devices" \
  -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
  -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -addext "nameConstraints=critical,permitted;DNS:host.home.arpa,excluded;IP:0.0.0.0/0.0.0.0,excluded;IP:0:0:0:0:0:0:0:0/0:0:0:0:0:0:0:0" \
  -out authority.pem
```

**The host's certificate.** An iPhone refuses one that is valid for more than 825 days. Its key has no passphrase, since the host reads it by itself:

```sh
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out host.key
openssl req -new -key host.key -subj "/CN=host.home.arpa" -out host.csr
printf '%s\n' "basicConstraints=critical,CA:FALSE" "keyUsage=critical,digitalSignature" "extendedKeyUsage=serverAuth" "subjectAltName=DNS:host.home.arpa" > host.ext
openssl x509 -req -in host.csr -CA authority.pem -CAkey authority.key -CAcreateserial -sha256 -days 800 -extfile host.ext -out host.pem
```

`host.pem` and `host.key` are the two files of the setting below. `authority.pem` goes to your devices.

Then **take the authority's key off the machine**, `authority.key` (a memory stick in a drawer), and delete it here. You need it again only to renew. This matters: whoever holds that key can make certificates your phone trusts. Make no other certificate for the host's name with this authority: a server with one, on any port of that name, would be sent your phone's cookie.

The two files the host reads, its certificate and its key, must lie outside the install and every workspace, belong to you and be readable by nobody else (`chmod 600`, both of them).

## 2. Trust it on each device

Copy the authority's certificate (never a key) to the device.

- iPhone or iPad (not tried): open the file, then install the profile under Settings, General, VPN and Device Management. Then turn it on under Settings, General, About, Certificate Trust Settings. Without this second step the phone does not trust it.
- Android (not tried): Settings, Security, Encryption and credentials, Install a certificate, CA certificate.
- Your laptop's browser needs it too, since with the setting it uses the encrypted address like everybody else.

## 3. The setting

Add `hostNetwork` to `config.json` at the root of the install, with all five entries:

```json
{
  "hostNetwork": {
    "name": "host.home.arpa",
    "address": "192.168.1.50",
    "port": 7443,
    "certificateFile": "/full/path/to/the/certificate",
    "keyFile": "/full/path/to/its/key-file"
  }
}
```

- `name`: what the devices type, as in the certificate.
- `address`: the one address of this machine on the home network, as numbers. Never `0.0.0.0` and never a public one.
- `port`: the port of the address.
- `certificateFile` and `keyFile`: the two files, by their full paths.

Start the console in a terminal of your own with `./duncan serve '{}'` (in a checkout of the engine, `node mcp-server/dist/cli.js serve '{}'`). It prints the address, `https://host.home.arpa:7443`, and no link. If anything of the setting is wrong it does not start and says what: a file missing, expired, open to others or not for the name, or an address this machine does not have.

## 4. Pair the first device

In a second terminal of your own:

```sh
./duncan devices-code
```

It shows a code of ten signs. It works for five minutes, for one device, and five wrong tries end it. It is shown only in a terminal of a person: an agent is refused.

On the phone, open the address, type the code and a name for the phone, and press Pair. The phone stays paired until you take it off, over restarts of the host. It is kept by a cookie that the browser holds at most 400 days (some browsers shorter), renewed at every visit: a phone you use never pairs again, one left away longer than that needs a new code.

## A second phone, a new one, a lost one

- **Another device:** on a paired one, open "Your devices" and press "Show a code". Type it on the new device. Every other device shows on its next page that one was added.
- **A lost phone:** open "Your devices" and press "Take off" beside it. It can do nothing more, and a page it has open stops. From a terminal: `./duncan devices '{"action":"list"}'` and `./duncan devices '{"action":"remove","device":"my phone"}'`. You may also ask an agent in a session of your own to do this: it may take devices off, never pair one.
- **Everything lost:** `./duncan devices '{"action":"remove-all"}'`, then pair again from the terminal.

## Shutting the way

`./duncan devices '{"action":"shut"}'` closes the way from the network and takes off every device. A running host goes on for this machine only and prints a new link in its terminal. To open again: `./duncan devices-code '{"reopen":true}'`, then start `serve` anew.

## Renewing the certificate

The pages say when it ends, from thirty days before, or from a third of its life where that is shorter. Bring the authority's key back into the folder for the moment, type the four commands of the host's certificate again, and take the key away again. The devices need nothing new. A running host takes it up within a minute, with no restart. A faulty new file is refused and the old one stays in use.

## WSL

All of this is not tried on a real network yet.

WSL 2 normally has a network of its own behind Windows, so the home network cannot reach it. Set mirrored networking (Windows 11 22H2 or newer), in `%UserProfile%\.wslconfig`, then run `wsl --shutdown`:

```ini
[wsl2]
networkingMode=mirrored

[experimental]
hostAddressLoopback=true
```

WSL then has the machine's own address on the home network: that is the `address` of the setting. The second entry lets the laptop's own browser reach it. Do not use a port forwarder (`netsh portproxy`) instead: every sender would then look like the laptop itself, so the check that drops senders from outside your network would see nothing.

In PowerShell as administrator, mark the home network private and open one port, on private networks only:

```powershell
Get-NetConnectionProfile
Set-NetConnectionProfile -InterfaceAlias "Wi-Fi" -NetworkCategory Private
New-NetFirewallRule -DisplayName "Home host" -Direction Inbound -Protocol TCP -LocalPort 7443 -Action Allow -Profile Private -RemoteAddress LocalSubnet
New-NetFirewallHyperVRule -Name HomeHost -DisplayName "Home host" -Direction Inbound -VMCreatorId '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}' -Protocol TCP -LocalPorts 7443
```

To undo: `Remove-NetFirewallRule -DisplayName "Home host"` and `Remove-NetFirewallHyperVRule -Name HomeHost`. A sleeping laptop answers nobody.

## What it holds against, and what not

It is built as if a stranger were always on your network.

- **It gives nothing away.** Without a paired device every address, known or not, answers the same page with the same status, with no version and no name.
- **It cannot be guessed into.** A code is one of more than a million million. After ten wrong tries in an hour, over all devices together, no code is taken for an hour, unless it is a new one from the terminal.
- **A stranger does not stop it.** Requests are limited in size and time before they are read, strangers have few connections, and paired devices have places of their own.
- **A page can do little.** Every page is sent with a policy that lets it run only the host's own scripts, send nothing elsewhere and stand in no other page.
- **You see it.** Refused tries are counted by the hour and the address, never what was tried, and your pages say when there were some.
- **You can shut it** with one command.

It does not hold against:

- A machine or a phone that is itself taken over. A program that runs as you on the machine can read and write the host's files, so it can pair a device.
- A stranger who keeps trying codes: they cannot get in, but they end every open code and bring the hour's pause, so pairing a new device can be hindered until you make a code in the terminal.
- A hole in Node or in the system. **Keep both up to date**: Node.js, and the operating system with its OpenSSL (on WSL, Windows too).
- Whoever holds the key of your authority or of the certificate.
