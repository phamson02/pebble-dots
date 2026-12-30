// The parts of the phone app's JavaScript runtime that Dots uses and TypeScript doesn't know.
declare const Pebble: {
  addEventListener(type: string, listener: (event: any) => void): void;
  sendAppMessage(packet: object, sent: () => void, failed: () => void): void;
  openURL(url: string): void;
  getActiveWatchInfo?(): {platform: string} | null;
};

interface XMLHttpRequest {
  _notAllowed?: boolean;
}

// wscript generates this from settings.html.
declare module 'dots-settings' {
  const html: string;
  export = html;
}

declare module 'dots-profiling' {
  const enabled: boolean;
  export = enabled;
}

declare module 'dots-opus' {
  const base64: string;
  export = base64;
}
