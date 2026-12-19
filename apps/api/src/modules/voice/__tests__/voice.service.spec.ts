import { BadRequestException } from '@nestjs/common';
import { VapiClient } from '../vapi.client';
import { VoiceService } from '../voice.service';
import { PLAN_CATALOG, isFeatureEnabled } from '../../../shared/plans/plan-catalog';

const KEY = 'vapi-private-key-1234567890';

function setup(status: 'connected' | 'invalid_credential', rows: object[] = []) {
  const writes: Record<string, unknown>[] = [];
  const write = (values: Record<string, unknown>) => {
    writes.push(values);
    return { returning: async () => [{ id: 'c1', provider: 'vapi', ...values }] };
  };
  const db = {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => rows }) }) }),
    insert: () => ({ values: write }),
    update: () => ({ set: (v: Record<string, unknown>) => ({ where: () => write(v) }) }),
  };
  const audit = { log: jest.fn() };
  const vapi = { checkKey: jest.fn().mockResolvedValue({ status, message: status === 'connected' ? null : 'recusada' }) };
  const encryption = { encrypt: (v: string) => `enc(${v.length})`, decrypt: () => KEY };
  const svc = new VoiceService(db as never, encryption as never, audit as never, vapi as never);
  return { svc, writes, audit };
}

describe('VoiceService — conexão com o provedor', () => {
  it('não grava nada quando o fornecedor recusa a chave', async () => {
    const { svc, writes } = setup('invalid_credential');
    await expect(svc.connect('t1', KEY, 'u1')).rejects.toBeInstanceOf(BadRequestException);
    expect(writes).toHaveLength(0);
  });

  it('grava cifrada e devolve só a máscara; a auditoria não leva a chave', async () => {
    const { svc, writes, audit } = setup('connected');
    const view = await svc.connect('t1', KEY, 'u1');
    expect(writes[0]).toMatchObject({ tenantId: 't1', keyLast4: '7890', status: 'connected' });
    expect(view.keyMask).toBe('••••7890');
    expect(JSON.stringify(view)).not.toContain(KEY);
    expect(JSON.stringify(audit.log.mock.calls)).not.toContain(KEY);
  });

  it('teste que falha atualiza o status e preserva a última validação', async () => {
    const validatedAt = new Date('2026-01-01');
    const { svc, writes } = setup('invalid_credential', [{ id: 'c1', encryptedApiKey: 'x', lastValidatedAt: validatedAt }]);
    await svc.test('t1', 'u1');
    expect(writes[0]).toMatchObject({ status: 'invalid_credential', lastValidatedAt: validatedAt });
  });
});

describe('VapiClient — tradução das respostas do fornecedor', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    [200, 'connected'],
    [401, 'invalid_credential'],
    [403, 'insufficient_permission'],
    [429, 'limit_reached'],
    [500, 'unavailable'],
  ])('HTTP %i vira %s', async (http, expected) => {
    jest.spyOn(global, 'fetch').mockResolvedValue({ ok: http < 300, status: http } as Response);
    expect((await new VapiClient().checkKey(KEY)).status).toBe(expected);
  });

  it('falha de rede vira unavailable', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('network'));
    expect((await new VapiClient().checkKey(KEY)).status).toBe('unavailable');
  });
});

describe('Voice AI — ativação', () => {
  it('nasce desligado em todos os planos e só liga por exceção do admin', () => {
    for (const plan of Object.values(PLAN_CATALOG)) {
      expect(isFeatureEnabled(plan, {}, 'voice')).toBe(false);
      expect(isFeatureEnabled(plan, { voice: true }, 'voice')).toBe(true);
    }
  });
});
