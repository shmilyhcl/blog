export interface AcceptanceTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  criteria: string[];
}

export const ACCEPTANCE_TEMPLATES: AcceptanceTemplate[] = [
  {
    id: 'backend-api',
    name: '后端 API / 微服务接口',
    category: '开发',
    description: '适用于新增或修改 RESTful API 接口的完整性验收',
    criteria: [
      '接口路径与响应状态码严格符合 RESTful 规范，数据结构与契约定义一致',
      '核心业务逻辑与边界条件单元测试通过率 100%，无并发竞态风险',
      '异常入参（400 参数校验失败、404 资源不存在、409 冲突）均有明确错误提示',
      '敏感字段经过脱敏与权限守卫校验，不产生数据越权隐患',
    ],
  },
  {
    id: 'frontend-component',
    name: '前端组件 / 交互页面',
    category: '开发',
    description: '适用于前端 UI 组件开发、页面排版与核心交互',
    criteria: [
      'UI 视觉与交互严格符合设计稿与规范，主流分辨率自适应无错位',
      '正常与异常用户操作路径（加载态、空状态、错误提示、防重提交）完整可交互',
      '控制台无报错或未捕获的 Promise 异常，销毁时清理定时器与事件监听',
      '页面响应迅速，无无效高频重渲染或性能卡顿',
    ],
  },
  {
    id: 'bugfix',
    name: 'Bug 缺陷修复',
    category: '质量',
    description: '适用于线上或测试环境报告的问题闭环修复',
    criteria: [
      '重现步骤中描述的缺陷与异常表现已被彻底消除',
      '新增针对本缺陷场景的回归测试用例，确保未来同类输入不再出错',
      '未破坏现有已有功能行为，全量相关测试用例均保持绿灯',
    ],
  },
  {
    id: 'refactor-governance',
    name: '架构重构与代码治理',
    category: '架构',
    description: '适用于技术债偿还、性能优化、事务化与模块拆分',
    criteria: [
      '重构前后所有既有单元测试与自动化测试 100% 保持绿灯通过',
      '消除冗余代码与潜在安全风险，提升代码内聚性与可维护性',
      '对外暴露的公共函数接口与数据结构严格保持向后兼容',
    ],
  },
  {
    id: 'security-hardening',
    name: '安全加固与防御',
    category: '安全',
    description: '适用于权限控制、注入防护、命令过滤与防越权',
    criteria: [
      '输入输出全链路经过净化与白名单过滤，彻底防御命令注入/SQL注入/XSS',
      '涉及文件系统、子进程执行或外部网络请求时，有严格沙箱与地址校验',
      '敏感信息（API Key、Token、密码）在日志与错误响应中均被完全净化',
    ],
  },
];
