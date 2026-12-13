import {
  GetSecretValueCommand,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';

/**
 * Loads the API key from Secrets Manager into EDR_API_KEY when
 * EDR_API_KEY_SECRET_ARN is set. The value is never logged.
 */
export async function loadApiKeyFromSecret(
  client: Pick<SecretsManagerClient, 'send'> = new SecretsManagerClient({}),
): Promise<void> {
  const secretId = process.env.EDR_API_KEY_SECRET_ARN;
  if (!secretId) {
    return;
  }

  const response = await client.send(
    new GetSecretValueCommand({ SecretId: secretId }),
  );
  if (!response.SecretString) {
    throw new Error('API key secret has no string value');
  }

  process.env.EDR_API_KEY = response.SecretString;
}
