import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { loadApiKeyFromSecret } from './api-key-secret';

describe('loadApiKeyFromSecret', () => {
  const previous = { ...process.env };

  afterEach(() => {
    process.env = { ...previous };
  });

  it('does nothing when no secret is configured', async () => {
    delete process.env.EDR_API_KEY_SECRET_ARN;
    const send = jest.fn();

    await loadApiKeyFromSecret({ send } as never);

    expect(send).not.toHaveBeenCalled();
  });

  it('loads the API key from the configured secret', async () => {
    process.env.EDR_API_KEY_SECRET_ARN = 'arn:aws:secretsmanager:r:a:secret:k';
    const send = jest.fn(async () => ({ SecretString: 'from-secret' }));

    await loadApiKeyFromSecret({ send } as never);

    const command = (send.mock.calls[0] as unknown[])[0];
    expect(command).toBeInstanceOf(GetSecretValueCommand);
    expect((command as GetSecretValueCommand).input.SecretId).toBe(
      process.env.EDR_API_KEY_SECRET_ARN,
    );
    expect(process.env.EDR_API_KEY).toBe('from-secret');
  });

  it('fails when the secret has no value', async () => {
    process.env.EDR_API_KEY_SECRET_ARN = 'arn:aws:secretsmanager:r:a:secret:k';
    const send = jest.fn(async () => ({}));

    await expect(loadApiKeyFromSecret({ send } as never)).rejects.toThrow(
      'no string value',
    );
  });
});
