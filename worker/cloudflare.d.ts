// O mínimo dos tipos do Cloudflare que este projeto usa.
declare module 'cloudflare:workers' {
  export class DurableObject {
    protected ctx: {
      storage: { get<T>(chave: string): Promise<T | undefined>; put(chave: string, valor: unknown): Promise<void> };
    };
    constructor(ctx: unknown, env: unknown);
  }
}
