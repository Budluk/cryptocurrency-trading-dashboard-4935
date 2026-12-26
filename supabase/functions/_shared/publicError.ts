/**
 * Erro cuja mensagem pode ser devolvida ao cliente (validação, limite de risco,
 * confirmação ausente etc.). Qualquer outro erro é tratado como interno: o
 * detalhe fica no log do servidor e o cliente recebe uma mensagem genérica.
 */
export class PublicError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublicError';
  }
}

export function publicErrorMessage(error: unknown, fallback: string): string {
  return error instanceof PublicError ? error.message : fallback;
}
