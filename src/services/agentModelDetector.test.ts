import { describe, it, expect } from 'vitest';
import {
  classifyModelTier,
  inferCardComplexity,
  scoreModelFitness,
} from './agentModelDetector';

describe('agentModelDetector', () => {
  it('classifies flagship, balanced, and fast models accurately', () => {
    expect(classifyModelTier('qwen3.7-plus', 'claude')).toBe('flagship');
    expect(classifyModelTier('gpt-6-luna', 'codex')).toBe('flagship');
    expect(classifyModelTier('claude-sonnet-4-5', 'claude')).toBe('flagship');
    expect(classifyModelTier('glm-5', 'claude')).toBe('balanced');
    expect(classifyModelTier('deepseek-v4.1-flash', 'codearts')).toBe('fast');
    expect(classifyModelTier('agnes-3.0-flash')).toBe('fast');
  });

  it('infers task complexity deterministically from title/description/acceptance', () => {
    expect(inferCardComplexity({
      title: '创建一个现代化博客系统',
      description: '包含 JWT 登录鉴权、数据库迁移、独立管理后台',
      acceptance: ['a', 'b', 'c', 'd'],
    })).toBe('complex');

    expect(inferCardComplexity({
      title: '修复 README 错别字并调整颜色样式微调',
      description: '文档微调',
      acceptance: ['文档无错别字'],
    })).toBe('lightweight');

    expect(inferCardComplexity({
      title: '给文章列表增加分页参数',
      description: '支持 page 和 pageSize',
      acceptance: ['分页返回正确'],
    })).toBe('standard');
  });

  it('routes complex tasks toward flagship models and lightweight tasks toward fast models', () => {
    expect(scoreModelFitness('flagship', 'complex')).toBeGreaterThan(scoreModelFitness('balanced', 'complex'));
    expect(scoreModelFitness('balanced', 'complex')).toBeGreaterThan(scoreModelFitness('fast', 'complex'));

    expect(scoreModelFitness('fast', 'lightweight')).toBeGreaterThan(scoreModelFitness('balanced', 'lightweight'));
    expect(scoreModelFitness('balanced', 'lightweight')).toBeGreaterThan(scoreModelFitness('flagship', 'lightweight'));
  });
});
