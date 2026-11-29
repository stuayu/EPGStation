import * as dgram from 'dgram';
import { DlnaSsdpSocket } from './DlnaSsdpResponder';

/**
 * Node の dgram (reuseAddr 付き udp4) を DlnaSsdpSocket へ合わせる。
 * bind の失敗は error イベントで届くため、ここでは例外を投げない
 * @return DlnaSsdpSocket
 */
export const createNodeSsdpSocket = (): DlnaSsdpSocket => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    return {
        onMessage(listener) {
            socket.on('message', (message, rinfo) => {
                listener(message.toString('utf8'), { address: rinfo.address, port: rinfo.port });
            });
        },
        onError(listener) {
            socket.on('error', listener);
        },
        bind(port, onListening) {
            socket.bind(port, onListening);
        },
        addMembership(group, address) {
            socket.addMembership(group, address);
        },
        setMulticastTtl(ttl) {
            socket.setMulticastTTL(ttl);
        },
        setMulticastInterface(address) {
            socket.setMulticastInterface(address);
        },
        send(text, port, address, onDone) {
            socket.send(text, port, address, err => onDone(err ?? null));
        },
        close(onClosed) {
            socket.close(() => onClosed());
        },
    };
};
