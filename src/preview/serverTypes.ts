export interface PreviewServer {
  readonly url: string;
  readonly port: number;
  readonly label: string;
  dispose(): Promise<void>;
}
