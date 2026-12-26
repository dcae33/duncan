# The console from a phone at home

The console, `serve`, normally listens on this machine only. With one setting it also answers your phone and your other devices on your home network, so you can start sessions, allow or refuse their steps and answer their questions from the sofa. You can also ask a question about your own files there, which changes nothing ([Ask a question](host-sessions.md#ask-a-question)). This guide goes from nothing to a paired phone. It is written for the person who administers the machine. How sessions work is in [`host-sessions.md`](host-sessions.md). For two people, each with a host of their own, see [Two people on one machine](#two-people-on-one-machine).

**What was tried, and what not.** One Android phone was paired with a host inside WSL on Windows 11 and ran sessions: on 24 December 2026 over the home WiFi, and on the 25th through a WireGuard tunnel, both on the WiFi the laptop was on. Without the tunnel it reached nothing. Not tried: an iPhone, a real restart or sleep, the use from outside the home, `ufw`, and a device other than that phone. The lines marked "not tried" say which.

## What this opens, and what it does not

It opens one encrypted address, on the one network address you name, to devices whose own address is a private one of that network. Everything there asks for a paired device: each page, read and button. A device that is not paired gets one page, where a code is typed, and that page names no person, project or session.

The host opens nothing to the internet, it needs no account anywhere and no third party sits between your phone and the machine. To reach it from another network you run a tunnel of your own: see "Reaching it from anywhere". Without the setting nothing changes.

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
- Android (tried once, with Chrome): Settings, search for "CA certificate", install it from the file. The names of the menus differ between phones. Android warns that the network may be watched: that comes with every certificate of your own.
- Your laptop's browser needs it too, since with the setting it uses the encrypted address like everybody else.

## 3. The setting

Add `hostNetwork` to `config.json` at the root of the install, with all five entries. It is never set beside `hostProgram`, the entry of [a program that runs the console](host-for-a-program.md):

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
- `address`: the one address of this machine on the home network or in your tunnel, as numbers, or the name of one network interface (see below). Never `0.0.0.0`, never a public one and never one of `169.254`, which a machine gives itself when it has none.
- `port`: the port of the address.
- `certificateFile` and `keyFile`: the two files, by their full paths.

Start the console in a terminal of your own with `./duncan serve '{}'` (in a checkout of the engine, `node mcp-server/dist/cli.js serve '{}'`). It prints the address, `https://host.home.arpa:7443`, and no link. If anything of the setting is wrong it does not start and says what: a file missing, expired, open to others or not for the name, or a public address given in numbers. An address the machine does not have yet is no fault: the host starts, listens nowhere and waits for it, and names a fault of the certificate only once the address is there.

### An interface in place of an address

A laptop gets another address in another house. Name the network interface instead, as `ip -4 addr` lists it (a short name of letters, digits, `-` and `_`, such as `eth1` or `wlan0`; a name with spaces is not taken):

```json
"address": "eth1"
```

The host takes the one private IPv4 address of that interface and follows it when it changes. IPv6 addresses are passed over, and so is an address of `169.254`: an interface with nothing else has no address yet. Where the interface has a public IPv4 address or more than one private one, or where `name` is an address other than the interface's, nothing listens, at the start as later: the host runs, its log says why, and it opens when the fault is gone. While the way is closed, `./duncan devices '{"action":"list"}'` and `./duncan devices-code` say so and why. The certificate still has to be for `name`, and `name` has to lead to the new address: that is your router's or your network's work, not the host's.

The host looks every few seconds. When the address is gone, changes or would no longer pass these checks, it closes: nothing listens, its log says why, your sessions go on and your devices stay paired. It opens again, through the same checks, when it can, and its pages then say for a day when it was closed.

**Be careful with the interface of the WiFi.** The host follows it onto any network the laptop joins that gives it a private address, a café's or a hotel's too, and everybody there can then try to reach it. The connection is still encrypted and asks for a paired device, and on WSL the firewall rule below answers on private networks only. To reach the host from elsewhere, use a tunnel of your own and name its interface. Where you want nobody to be able to try, shut the way or stop the host.

## 4. Pair the first device

In a second terminal of your own:

```sh
./duncan devices-code
```

It shows a code of ten signs. It works for five minutes, for one device, and five wrong tries end it. It is shown only in a terminal of a person: an agent is refused.

On the phone, open the address, type the code and a name for the phone, and press Pair. The phone stays paired until you take it off, over restarts of the host. It is kept by a cookie that the browser holds at most 400 days (some browsers shorter), renewed at every visit: a phone you use never pairs again, one left away longer than that needs a new code.

## 5. Let it run by itself

On a machine with systemd the host can be a service of your account, so that it is there after a restart with nothing typed. Print its description; it installs nothing:

```sh
./duncan host-service
```

The first lines of what it prints are the lines to type, with the file's real name in place of `{id}`:

```sh
mkdir -p ~/.config/systemd/user
./duncan host-service > ~/.config/systemd/user/duncan-host-{id}.service.new && mv ~/.config/systemd/user/duncan-host-{id}.service.new ~/.config/systemd/user/duncan-host-{id}.service
systemctl --user daemon-reload && systemctl --user enable --now duncan-host-{id}.service
loginctl enable-linger
```

The last one lets it run with nobody signed in, from the system's start. Stop a host that runs in a terminal first: one host runs per install. Without `hostNetwork` the service's pages can only be read, on this machine, so set it before.

```sh
journalctl --user -u duncan-host-{id}.service
systemctl --user stop duncan-host-{id}.service
systemctl --user disable --now duncan-host-{id}.service && rm ~/.config/systemd/user/duncan-host-{id}.service && systemctl --user daemon-reload
```

These look at its log, stop it and take it out. The log holds no link and no code; a code is still shown only by `devices-code` in your own terminal.

After an upgrade of the engine the description names the old one. `upgrade` says so; print the file again with the second line above, which replaces it only when the printing succeeded, then:

```sh
systemctl --user daemon-reload && systemctl --user restart duncan-host-{id}.service
```

How it ends tells the service whether to start it again: `0` an orderly end, `75` a fault that may pass by itself (a certificate not valid yet by the machine's clock, a port still taken), `78` one that will not (a wrong setting, a second host), after which it is not started again. After eight starts in twenty minutes it gives up: `systemctl --user reset-failed duncan-host-{id}.service` and start it.

After the way was shut a service's host ends, since it has no terminal to print a link in: see "Shutting the way".

## Reaching it from anywhere: a tunnel of your own

WireGuard is a tunnel between your own devices. Through it your phone reaches the host from another network as it does at home, with no company's server in between. The engine neither installs it nor starts it, and reads none of its keys. It was tried once, with one Android phone and a laptop on the same WiFi, the tunnel ending inside WSL. Not tried: the way from outside your home, `ufw`, taking off a lost phone in the tunnel, and a restart.

The setup below has two ends, the machine with the host and a phone. Here the machine is `10.44.0.1` in the tunnel and the phone `10.44.0.2`, the tunnel is the interface `wg0` and its port is `51820`. Install WireGuard on both.

### Keys

Each device makes its own pair of keys. The private half stays on the device where it was made. Only the public half goes to the other end. On the machine, in a terminal of your own:

```sh
umask 077
wg genkey | tee privatekey | wg pubkey > publickey
```

The application on a phone makes the phone's pair itself.

### The two ends

On the machine, `/etc/wireguard/wg0.conf`:

```ini
[Interface]
Address = 10.44.0.1/24
ListenPort = 51820
PrivateKey = (what the file privatekey holds)

[Peer]
PublicKey = (the phone's public key)
AllowedIPs = 10.44.0.2/32
```

Give the machine's address with the range of all your devices (`/24`) and not as a single address: the host lets in only senders of that range. Each further device gets a `[Peer]` part of its own, with its own address.

The file holds the private half, so make it the system administrator's alone, and delete the file `privatekey` once its text is in there:

```sh
sudo chown root:root /etc/wireguard/wg0.conf && sudo chmod 600 /etc/wireguard/wg0.conf
rm privatekey
```

On the phone, in its application:

```ini
[Interface]
Address = 10.44.0.2/24
PrivateKey = (made by the application)

[Peer]
PublicKey = (the machine's public key)
Endpoint = 192.168.1.50:51820
AllowedIPs = 10.44.0.1/32
PersistentKeepalive = 25
```

`Endpoint` is where the phone finds the machine: here its address on your home network, to try the tunnel at home first. With `PersistentKeepalive` the phone sends a small packet every 25 seconds. Without it a phone may send nothing until something uses the tunnel, and a router in between may forget the connection.

Bring the tunnel up and down on the machine, and look at it:

```sh
sudo wg-quick up wg0
sudo wg show
sudo wg-quick down wg0
```

The tunnel is also to be there after a restart. How your system starts it by itself is not covered here: see its WireGuard documentation.

### The host inside the tunnel

In `hostNetwork`, name the tunnel's interface and give as `name` the machine's address in the tunnel:

```json
"name": "10.44.0.1",
"address": "wg0"
```

That address never changes, while a phone away from home finds no name of your home without a name service. Every device, this machine's own browser too, then opens `https://10.44.0.1:7443` (where the tunnel ends inside WSL, a browser in Windows may not reach it: not tried), and a device paired under another name pairs anew. While the tunnel is down the host listens nowhere and waits for it.

The certificate has to be made for the machine's address in the tunnel, and the authority of section 1, which may vouch for a name and for no address, cannot make it. It needs an authority of its own that may vouch for this one address and for nothing else. Do not trust one without such a limit on your phone: whoever got its key could stand in for any site. The limit has to cover names as well: an authority limited to addresses alone can still vouch for every site by its name.

### The firewall

Let the host's port in from the tunnel alone, and the tunnel's own port from anywhere. With `ufw`:

```sh
sudo ufw allow in on wg0 to any port 7443 proto tcp
sudo ufw allow 51820/udp
sudo ufw status verbose
```

`ufw` does nothing until it is enabled, and denies what comes in once it is. Before `sudo ufw enable`, allow whatever else you reach this machine by. A rule you made earlier that opens the host's port to the home network goes: delete it with `sudo ufw delete` and the rule as you typed it.

The rule by interface (`in on wg0`) is what keeps the WiFi out. The host judges a sender by its address alone, and the system takes a packet for the tunnel's address on any interface: where the range of the WiFi or the cable overlaps the tunnel's, only that rule stops a device there from reaching the pairing page.

On WSL the rules of the section below that open the host's port are not wanted: take them out. `ufw` is not needed there, since Windows holds back whatever no rule lets in.

### Where the tunnel ends inside WSL

Tried once, on Windows 11 with WSL 2.6.3 and mirrored networking (see the section on WSL). Windows needs one rule, for the tunnel's port alone. In PowerShell as administrator:

```powershell
New-NetFirewallHyperVRule -Name HomeTunnel -DisplayName "Home tunnel" -Direction Inbound -VMCreatorId '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}' -Protocol UDP -LocalPorts 51820 -RemoteAddresses LocalSubnet -Action Allow
```

`LocalSubnet` lets in the devices of your own network only. To undo: `Remove-NetFirewallHyperVRule -Name HomeTunnel`.

**If the phone does not get through** (`sudo wg show` names no `latest handshake` after a minute), let an ordinary program open the port once and give it back to the tunnel:

```sh
sudo wg set wg0 listen-port 51821 &&
python3 -I -c 'import socket; s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(("0.0.0.0", 51820)); s.close()' &&
sudo wg set wg0 listen-port 51820
```

Then switch the tunnel on the phone off and on, and wait a minute. This was needed at the first start of the tunnel and not at a later one. The cause is not proven: it looks as if Windows passes a port on to WSL only once an ordinary program there has opened it, and WireGuard opens its own inside the system's kernel.

### From outside your home

Your router passes one port on to the machine: the tunnel's, `51820` over UDP, and never the host's. The phone's `Endpoint` is then your home's address on the internet. Some providers let nothing in from outside, and then this does not work. Where your home's address changes, you need a way to find it again, such as a name that your router or a name service keeps current.

### A lost phone

Take it off in both places. In the host, as under "A second phone, a new one, a lost one". In the tunnel, take its `[Peer]` part out of `wg0.conf`, and out of the running tunnel:

```sh
sudo wg set wg0 peer 'the public key of the lost phone' remove
```

### What the tunnel does not hold against

- A phone or a machine that is itself taken over: whoever has it has its key.
- A device you let into the tunnel reaches whatever else listens on the machine there, unless the firewall refuses it.
- A hole in WireGuard or in the system. Keep them up to date on both ends.

The tunnel lets a device reach the host. The host still asks for a paired device.

## What a sleeping or moving machine does

- A sleeping laptop answers nobody, and nothing can wake it from the phone.
- After it wakes, a session that waited for you still waits and takes your answer. A code that was open is over. A run is not cut for the hours the machine slept.
- A run whose connection to the model did not survive the sleep ends by itself: the command line says so, or the host gives it up after six minutes in which it waited for the model and nothing came. The session says it was interrupted, and "Go on" goes on. While a tool or a hook is at work, or a question waits for you, silence is no fault; a dead connection of a subagent is not noticed while the subagent is at work, and the run then lasts until you stop it or its 24 hours are over.

None of this was tried with a real sleep yet.

## A second phone, a new one, a lost one

- **Another device:** on a paired one, open "Your devices" and press "Show a code". Type it on the new device. Every other device shows on its next page that one was added.
- **A lost phone:** open "Your devices" and press "Take off" beside it. It can do nothing more, and a page it has open stops. From a terminal: `./duncan devices '{"action":"list"}'` and `./duncan devices '{"action":"remove","device":"my phone"}'`. You may also ask an agent in a session of your own to do this: it may take devices off, never pair one.
- **Everything lost:** `./duncan devices '{"action":"remove-all"}'`, then pair again from the terminal.

## Shutting the way

`./duncan devices '{"action":"shut"}'` closes the way from the network and takes off every device. A running host goes on for this machine only and prints a new link in its terminal; where the port for that is taken, it ends its runs and itself and says why. One that has no terminal, a service's, ends its runs and itself, and you start the console by hand. To open again: `./duncan devices-code '{"reopen":true}'`, then start `serve` anew.

## Renewing the certificate

The pages say when it ends, from thirty days before, or from a third of its life where that is shorter. Bring the authority's key back into the folder for the moment, type the four commands of the host's certificate again, and take the key away again. The devices need nothing new. A running host takes it up within a minute, with no restart. A faulty new file is refused and the old one stays in use.

## Two people on one machine

Each person gets an account of the operating system, and in it an install, a host, a certificate, a sign-in and a phone of their own. This part is for the person who administers the machine, here with the account `first`. The other person gets the account `second`.

**Tried, and not:** the engine's tests ran two installs under one account, with a stand-in for the model's command line, and no attempt from one on the other got through. Not tried: two accounts, two tunnels, and the steps below from start to end.

### Tell the second person first

- "Whoever administers this machine can open any folder on it, yours too: your notes, your sessions and your sign-in."
- "Everybody with an account here can see the command lines of running programs. While your session runs, they show the names of your folders and of some projects, and the commands your agent runs, with the words it searches for."

What a person writes to a session is not on a command line. The sandbox's command line holds the paths it shows, and what the agent runs, a search for your words among it, stands there while it runs. So do the instructions of Duncan's other model jobs (the night shift, a review, a benchmark run, the recall eval).

Linux can hide each account's programs from the others: the option `hidepid` of `/proc`, in `man proc`. Not tried with a host, and some system services need an exception from it.

### Two accounts, closed to each other

In your own account:

```sh
sudo adduser second
sudo chmod 700 /home/first /home/second
ls -ld /home/first /home/second
```

`adduser` asks for a password: let the second person type it. The last command shows `drwx------` for both. Give the new account no administrator's rights (on Ubuntu, leave it out of the group `sudo`), and put neither account in the other's group. Keep each install inside its owner's home, and not on a Windows drive.

### Programs and an install for each

Both accounts need Node ([`installing.md`](installing.md) says which version) and the vendor's command line, `claude`, installed by the vendor's instructions. A program that lies in one person's home is not there for the other. Bubblewrap is installed once: `sudo apt install bubblewrap`.

Neither account can read the other's folders, so hand the release over in a folder that you alone can write. Put the archive and its checksum file there:

```sh
mkdir -m 755 /var/tmp/duncan-release
cp duncan-{version}.tar.gz duncan-{version}.tar.gz.sha256 /var/tmp/duncan-release/
chmod 644 /var/tmp/duncan-release/*
```

Then, in each account that has no install yet, check, unpack and set up, as [`installing.md`](installing.md) explains:

```sh
cd /var/tmp/duncan-release && sha256sum -c duncan-{version}.tar.gz.sha256
mkdir -p ~/duncan/engine/{version}
tar -xzf /var/tmp/duncan-release/duncan-{version}.tar.gz -C ~/duncan/engine/{version}
cd ~/duncan
node engine/{version}/mcp-server/dist/cli.js install-init '{"name":"main","sphere":"main","boundary":"never-leaves"}'
./duncan engine-verify '{}'
```

### A name and a sign-in

Add the person's name to `config.json` of their install, beside what it holds. Every page of the host then says `Host of` and the name, so that nobody writes in the wrong one:

```json
"hostPerson": "Sam"
```

Then each person signs in, in their own account: they start `claude` in a terminal and sign in there, or name a key of their own ([`model-setting.md`](model-setting.md)). A subscription is one person's own, by the vendor's terms. `./duncan models-status '{}'` shows the sign-in and whether the machine can build the sandbox. The vendor's variable for a long-lived sign-in (`CLAUDE_CODE_OAUTH_TOKEN`) does not count, since no session is given it.

### An address and a certificate for each

Do not give both hosts one address with two ports. A browser sends a cookie by name and not by port, so each host would be sent the other's cookie, and whoever holds the second certificate could stand in for the first host. Each host needs an address of its own, and a certificate from an authority of its own, made in its account.

In the tunnel, that is an interface for each person, with its own range, port and phone:

| Account | Interface | Machine | Phone | Tunnel's port |
|---|---|---|---|---|
| `first` | `wg0` | `10.44.0.1` | `10.44.0.2` | `51820` |
| `second` | `wg1` | `10.45.0.1` | `10.45.0.2` | `51830` |

Set each up as under "Reaching it from anywhere", with its own values in place of those written there, in the firewall and on the phone too. On WSL the second tunnel needs a Windows rule of its own, under another name (not tried). Each install names its own interface and address. For the second:

```json
"name": "10.45.0.1",
"address": "wg1"
```

Do not put the second address on the first interface: a host that names an interface with two private addresses stays closed. Without a tunnel, each host needs an address of its own on your home network, given in numbers. How a machine gets a second one is not covered here.

With its address in place, each person makes their own authority and certificate for it, as "The host inside the tunnel" says, and does sections 2 and 3 in their own account.

### Pair, and let both run

Each person pairs their own phone in their own account, as in section 4.

Then each puts in their own service, as in section 5. Sign in to the account properly for that: at the machine's own sign-in, or with `ssh second@localhost` where an SSH server runs (not tried). No way to sign in to the second account was tried on WSL yet, which has no sign-in screen of its own. After `su` or `sudo -u` the account's service manager does not answer `systemctl --user`. If `loginctl enable-linger` is refused, type this in your own account:

```sh
sudo loginctl enable-linger second
```

Each host counts its sessions for itself: with `hostSessionsAtOnce` at 3 in both, six can run at once, on one machine's memory.

Without `hostNetwork`, or after the way was shut, a host listens on `127.0.0.1`, where **every account of this machine can read its pages** with nothing asked. Both would take port 7317 there, so the second needs another: `./duncan serve '{"port":7400}'`.

### What a host says of its folders and its sign-in

A host looks whether another account can read its install, at its start (in the terminal, or the service's log) and on "Your devices". It closes nothing. It says what it finds:

- A folder **can be read by** the accounts it names, or by every other account. It gives the line to type, `chmod go-rwx` with the folder.
- A folder **is open to a group**, and this machine does not list who is in it. The same line closes it.
- A folder above the install **may be changed by** another account, which could move the install away and put another in its place. The line is `chmod go-w` with that folder.
- A folder of yours that others may pass and not list **can be entered**: what lies in it can be opened by whoever knows its name.
- The folder **belongs to** another account than the one the host runs as. Where a folder above it is your own, the line closes that one; else its owner or the administrator has to close it.

It judges by the marks of folders alone. Access lists beside them are not seen, and the administrator is not counted.

Where the host sees that no session could start, its first page shows "No session can start yet" in place of the form, with what is missing and what to do: a sign-in, a key or a spending limit that is not there, a model setting that cannot be used, sessions on hold, or `claude` not on the host's path. A sign-in that has run out is not seen: the form is there, and the session starts and ends as "Failed" with the vendor's words. Sign in again in that account (not tried).

### What holds the two apart

- **The accounts** hold against the other person, at a terminal too and with any program of theirs. They do not hold against the administrator.
- **The sandbox** holds every session a host starts to its own install: it sees nothing of the other's and cannot reach the other's host. It does not hold a session you open yourself in a terminal. There the accounts alone hold.
- **Pairing** holds the hosts: a device paired with one is a stranger to the other.

On WSL the accounts are much weaker: see "Two accounts on WSL".

### Taking the second person's install out

Ask them first what they want to keep: their notes go with their home. In your account:

```sh
sudo loginctl disable-linger second
sudo loginctl terminate-user second
sudo find /var/tmp -mindepth 1 -maxdepth 1 -user second -exec rm -rf {} +
sudo deluser --remove-home second
sudo wg-quick down wg1
sudo rm /etc/wireguard/wg1.conf
rm -r /var/tmp/duncan-release
```

The third line takes away what their account left under `/var/tmp`, outside its home, and has to run while the account is still there. The last takes away the folder the release was handed over in.

Delete the firewall rules you made for `wg1` and its port. On their phone, remove the tunnel and the authority's certificate. A key of theirs is revoked at the vendor.

## WSL

Tried once with a tunnel, as said above. The rules below, which open the host's own port to the home network, were tried on one evening in a narrower form: the rule for WSL alone, for that one network, with the network left "Public" in Windows.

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

### Starting with Windows, and staying awake

Neither was tried. Nothing inside WSL can start WSL when Windows starts, so Windows has to. And a WSL with nothing from Windows running in it is closed after 15 seconds, services or not. So that it stays awake, add this to `%UserProfile%\.wslconfig`, then `wsl --shutdown`:

```ini
[general]
instanceIdleTimeout=-1
```

Then a task that starts WSL when you sign in to Windows (not tried), in PowerShell:

```powershell
schtasks /Create /TN "Start WSL" /TR "wsl.exe --exec true" /SC ONLOGON
```

To undo: `schtasks /Delete /TN "Start WSL" /F`, and take the two lines out again. A WSL that is never closed keeps its memory until you shut it down. Whether the laptop sleeps, and what a closed lid does, is set in Windows, under power and sleep.

### Two accounts on WSL

Windows' drives (`/mnt/c`) and Windows' programs are open to every account in WSL, and with them an account can become the administrator, for example through `wsl.exe -u root` (not tried). So on WSL the accounts hold against mistakes, and not against a person with a terminal. Whoever uses Windows on the machine can open every account's files too.

The sockets for windows and sound under `/mnt/wslg` are open to every account too (seen by their marks, not tried). What another account can do with them is not known, nor whether the settings below close them.

To switch both off (not tried), put this in `/etc/wsl.conf`, then run `wsl --shutdown` in Windows:

```ini
[interop]
enabled=false

[automount]
enabled=false
```

After that no Windows program starts from a WSL terminal (an editor or a browser opened from there among them), and the Windows drives are no longer under `/mnt`.

## What it holds against, and what not

It is built as if a stranger were always on your network.

- **It gives nothing away.** Without a paired device every address, known or not, answers the same page with the same status, with no version and no name.
- **It cannot be guessed into.** A code is one of more than a million million. After ten wrong tries in an hour, over all devices together, no code is taken for an hour, unless it is a new one from the terminal.
- **A stranger does not stop it.** Requests are limited in size and time before they are read, strangers have few connections, and paired devices have places of their own.
- **A page can do little.** Every page is sent with a policy that lets it run only the host's own scripts, send nothing elsewhere and stand in no other page.
- **You see it.** Refused tries are counted by the hour and the address, never what was tried, and your pages say when there were some.
- **You can shut it** with one command.

It does not hold against:

- Whoever administers the machine, who can open any folder on it.
- Another account of the machine, which can see the command lines of running programs: the paths a session is shown, and the commands its agent runs. See [Two people on one machine](#two-people-on-one-machine).
- A machine or a phone that is itself taken over. A program that runs as you on the machine can read and write the host's files, so it can pair a device.
- A stranger who keeps trying codes: they cannot get in, but they end every open code and bring the hour's pause, so pairing a new device can be hindered until you make a code in the terminal.
- A hole in Node or in the system. **Keep both up to date**: Node.js, and the operating system with its OpenSSL (on WSL, Windows too).
- Whoever holds the key of your authority or of the certificate.
