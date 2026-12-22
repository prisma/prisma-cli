export interface Settings {
  port?: number;
  source: Source;
}
export type Source = "file" | "flag";
export interface NotReached {
  secret: string;
}
