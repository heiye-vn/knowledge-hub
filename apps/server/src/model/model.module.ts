import { Global, Module } from '@nestjs/common';
import { LlmFactory } from './llm.factory.js';

@Global()
@Module({
  providers: [LlmFactory],
  exports: [LlmFactory],
})
export class ModelModule {}

