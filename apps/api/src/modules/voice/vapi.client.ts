import { Injectable } from '@nestjs/common';
import type { VoiceConnectionStatus } from '../../database/schema/voice';

const VAPI_API_URL = 'https://api.vapi.ai';
const TIMEOUT_MS = 10_000;

export interface VapiKeyCheck {
  status: VoiceConnectionStatus;
  message: string | null;
}

@Injectable()
export class VapiClient {
  /** Leitura sem custo (lista 1 número) que confirma a chave privada no próprio fornecedor. */
  async checkKey(apiKey: string): Promise<VapiKeyCheck> {
    let response: Response;
    try {
      response = await fetch(`${VAPI_API_URL}/phone-number?limit=1`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return { status: 'unavailable', message: 'Não foi possível falar com a Vapi. Tente novamente em instantes.' };
    }
    if (response.ok) return { status: 'connected', message: null };
    if (response.status === 401) {
      return { status: 'invalid_credential', message: 'A Vapi recusou a chave. Use a chave privada (Private Key) da sua conta.' };
    }
    if (response.status === 403) {
      return { status: 'insufficient_permission', message: 'A chave não tem permissão para consultar os números da conta Vapi.' };
    }
    if (response.status === 402 || response.status === 429) {
      return { status: 'limit_reached', message: 'A conta Vapi atingiu um limite de uso ou está sem saldo.' };
    }
    return { status: 'unavailable', message: `A Vapi respondeu com erro (HTTP ${response.status}).` };
  }
}
