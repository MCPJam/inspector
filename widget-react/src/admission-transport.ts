import { PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";

// The AppBridge listens independently of the iframe's host event handler.
export class AdmissionTransport extends PostMessageTransport {
  constructor(private readonly blocked: () => boolean, target: Window) {
    super(target, target);
  }

  override async start() {
    const receive = this.onmessage;
    this.onmessage = (message) => {
      if (!this.blocked()) receive?.(message);
    };
    await super.start();
  }

  override async send(...args: Parameters<PostMessageTransport["send"]>) {
    if (this.blocked()) throw new Error("App permission is unavailable");
    return super.send(...args);
  }
}
