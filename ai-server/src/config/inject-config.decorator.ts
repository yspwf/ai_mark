import { Inject } from '@nestjs/common';
import { getConfigToken } from '@nestjs/config';

export type ConfigNamespace = 'app' | 'database' | 'redis' | 'jwt' | 'rateLimit' | 'db' | 'openai' | 'chatgpt' | 'proxy' | 'email' | 'sms' | 'oss' | 'wechat' | 'qiniu';

export function InjectConfig<N extends ConfigNamespace>(configKey: N): ParameterDecorator {
  return Inject(getConfigToken(configKey)) as ParameterDecorator;
}



