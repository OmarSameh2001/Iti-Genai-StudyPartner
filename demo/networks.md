# Networking basics

## Layers
The OSI model describes a network in seven layers. The physical layer sends bits over a cable or by radio. The data link layer moves frames between devices on the same local network and uses MAC addresses. The network layer moves packets between networks and uses IP addresses. The transport layer carries data between programs and uses port numbers.

## Switches and routers
A switch works at the data link layer and learns which MAC address is reached through each of its ports. A switch forwards a frame for a known MAC address only to the port that leads to that address. A switch floods a frame for an unknown MAC address to every port except the one the frame came from.
A router works at the network layer and reads the destination IP address of each packet. A router chooses the route with the longest matching prefix in its routing table. Each router lowers the time to live (TTL) of an IPv4 packet by at least one. A router drops a packet whose TTL has run out, which stops packets from circling forever.

## TCP and UDP
TCP opens a connection with a three-way handshake: SYN, SYN-ACK, ACK. TCP numbers the bytes it sends, so the receiver can put data in the right order and lost data can be sent again. TCP flow control uses a window size so that a fast sender does not overwhelm a slow receiver.
UDP has no handshake and does not resend lost datagrams. UDP suits live video, voice calls and DNS lookups, where waiting for a lost packet would cost more than doing without it or asking again.

## IP addresses and subnets
An IPv4 address has 32 bits, and an IPv6 address has 128 bits. In an IPv4 /24 network the first 24 bits name the network, which leaves 254 usable host addresses. The IPv4 ranges 10.0.0.0/8, 172.16.0.0/12 and 192.168.0.0/16 are private and are not routed on the public internet. Network address translation (NAT) lets many private hosts share one public address.

## DNS and DHCP
The Domain Name System (DNS) translates names into IP addresses. A DNS resolver may cache an answer for as long as the answer's TTL allows. A DNS A record holds an IPv4 address, and a DNS AAAA record holds an IPv6 address.
A DHCP server can give a host its IP address, subnet mask, default gateway and DNS server. The four steps of getting an address with DHCP are discover, offer, request and acknowledge.
