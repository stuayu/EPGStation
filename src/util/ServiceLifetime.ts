import type { ChildProcess } from 'node:child_process';
import type { Server } from 'node:http';
import type { Socket } from 'node:net';

/** A transport error isn't evidence that its process is dead. Wait for confirmed process exit
 * (or close on spawn failure), not IPC disconnect / an operational error. */
export function onChildClosed(
    child: ChildProcess,
    stopping: () => boolean,
    restart: () => void,
    diagnostic: (error: Error) => void,
    delayMs = 1000,
): void {
    child.on('error', diagnostic);
    let retired = false;
    const retire = (): void => {
        if (retired) return;
        retired = true;
        if (!stopping())
            setTimeout(() => {
                if (!stopping()) restart();
            }, delayMs);
    };
    child.once('exit', retire);
    child.once('close', retire);
}

/** Bind every listener, including separate Socket.IO ports, before reporting ready.
 * A failed sibling bind or shutdown rolls back only servers owned by this group. */
export class ServiceListeners {
    private accepting = false;
    private readonly ctl = new AbortController();
    private readonly servers = new Set<Server>();
    private readonly sockets = new Set<Socket>();
    public constructor(private report: (error: Error) => void = () => {}) {}
    public async open(
        items: { server: Server; port: number; host?: string }[],
        beforeServing?: () => Promise<void>,
    ): Promise<void> {
        if (this.ctl.signal.aborted || this.servers.size) throw new Error('ServiceListenersClosedOrStarted');
        try {
            const jobs = items.map(
                ({ server, port, host }) =>
                    new Promise<void>((ok, no) => {
                        if (!Number.isInteger(port) || port < 0 || port > 65535) {
                            no(new Error('InvalidServiceTcpPort'));
                            return;
                        }
                        this.servers.add(server);
                        server.on('error', this.report);
                        server.prependListener('connection', (socket: Socket) => {
                            if (!this.accepting || this.ctl.signal.aborted) {
                                socket.destroy();
                                return;
                            }
                            this.sockets.add(socket);
                            socket.once('close', () => this.sockets.delete(socket));
                        });
                        const cleanup = (): void => {
                            server.off('listening', ready);
                            server.off('error', fail);
                            this.ctl.signal.removeEventListener('abort', abort);
                        };
                        const ready = (): void => {
                            cleanup();
                            ok();
                        };
                        const fail = (err: Error): void => {
                            cleanup();
                            no(err);
                        };
                        const abort = (): void => fail(new Error('ServiceListenerStartupStopped'));
                        server.once('listening', ready);
                        server.once('error', fail);
                        this.ctl.signal.addEventListener('abort', abort, { once: true });
                        try {
                            server.listen({ port, host, signal: this.ctl.signal });
                        } catch (err) {
                            fail(err as Error);
                        }
                    }),
            );
            await Promise.all(jobs);
            if (this.ctl.signal.aborted) throw new Error('ServiceListenerStartupStopped');
            await beforeServing?.();
            if (this.ctl.signal.aborted) throw new Error('ServiceListenerStartupStopped');
            this.accepting = true;
        } catch (err) {
            this.close();
            throw err;
        }
    }
    public close(): void {
        if (this.ctl.signal.aborted) return;
        this.ctl.abort(); // cancels binds in progress and closes all accepting sockets
        for (const socket of this.sockets) socket.destroy(); // includes upgraded WebSockets
        this.sockets.clear();
    }
}

/** Fence synchronously before asynchronous teardown. A stuck drain does not leave
 * a web server orphaned forever. Exiting does NOT certify child/FD cleanup. */
export class WorkerLifetime {
    public stopping = false;
    public constructor(
        private drain: () => Promise<void>,
        private exit: (status: number) => void,
        private timeoutMs = 8000,
    ) {}
    public async stop(code: number): Promise<void> {
        if (this.stopping) return;
        this.stopping = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            await Promise.race([
                this.drain(),
                new Promise<never>((_, no) => {
                    timer = setTimeout(() => no(new Error('WorkerDrainDeadline')), this.timeoutMs);
                }),
            ]);
        } catch {
            code = 1;
        } finally {
            clearTimeout(timer);
            this.exit(code);
        }
    }
}
