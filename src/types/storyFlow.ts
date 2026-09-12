/**
 * Story / Novel Writing - Data Flow Types
 */

// ─── Node Types ──────────────────────────────────────────────────────────────

export type StoryFlowNodeType =
  | 'reference'      // 参考资料（上传文件/URL）
  | 'parse'          // 解析节点（提取属性）
  | 'attribute'      // 属性节点（人物/地图/背景等）
  | 'project'        // 项目节点（汇总所有输入）
  | 'generate'       // 生成节点（章节大纲/时间线等）
  | 'chapter'        // 章节节点（章节正文）
  | 'output';        // 输出节点（MD 文件）

export type AttributeType =
  | 'style'         // 故事风格
  | 'characters'    // 人物
  | 'background'    // 背景设定
  | 'map'           // 地图
  | 'worldview'     // 世界观
  | 'timeline'      // 时间线
  | 'plot'          // 情节
  | 'settings';     // 设定

export type NodeStatus = 'pending' | 'running' | 'completed' | 'failed' | 'parsing' | 'draft' | 'revised';

export interface UploadedFile {
  id: string;
  name: string;           // original filename
  size: number;           // bytes
  path: string;           // server path (relative to uploads/)
  textContent: string;    // extracted text
  mimeType?: string;
}

export interface StoryFlowNode {
  id: string;
  type: StoryFlowNodeType;
  x: number;
  y: number;
  status: NodeStatus;
  error?: string;

  // Reference node data
  files?: string[];          // uploaded file contents (legacy: pasted text)
  urls?: string[];           // URLs to fetch
  uploadedFiles?: UploadedFile[];  // uploaded file metadata + text content
  parsedData?: ParsedNovelData;  // parsed result
  parsingProgress?: { current: number; total: number; attr?: AttributeType };  // transient UI state

  // Attribute node data
  attributeType?: AttributeType;
  sourceRefId?: string;      // which reference node this came from
  attributeContent?: string; // the extracted content
  selected?: boolean;        // is this attribute selected for the project?

  // Project node data
  projectTitle?: string;
  projectTheme?: string;
  connectedAttributes?: Record<AttributeType, string[]>;  // attribute IDs connected to this project
  workingDir?: string;       // local path for saving chapters

  // Generate node data
  generateType?: AttributeType;  // what to generate
  inputAttributeIds?: string[];  // which attributes to use as input
  generatedContent?: string;     // the generated result

  // Chapter node data
  chapterNumber?: number;
  chapterTitle?: string;
  chapterContent?: string;
  localPath?: string;          // local MD file path
}

export interface StoryFlowEdge {
  id: string;
  fromNode: string;
  toNode: string;
  fromPort?: string;
  toPort?: string;
  fromAttr?: AttributeType | 'data';
  toAttr?: AttributeType | 'data';
}

export interface ParsedNovelData {
  style: string;
  characters: string;
  background: string;
  map: string;
  worldview: string;
  timeline: string;
  plot: string;
  settings: string;
  fullContent: string;
}

// ─── Node Config ─────────────────────────────────────────────────────────────

export const STORY_NODE_CONFIG: Record<StoryFlowNodeType, {
  label: string; icon: string; color: string; desc: string;
  inputPorts: { id: string; label: string; type: string }[];
  outputPorts: { id: string; label: string; type: string }[];
}> = {
  reference: {
    label: '参考资料', icon: '📚', color: 'purple', desc: '上传文件或输入 URL',
    inputPorts: [],
    outputPorts: [{ id: 'parsed', label: '解析结果', type: 'parsed' }]
  },
  parse: {
    label: '解析', icon: '🔍', color: 'violet', desc: '解析小说内容',
    inputPorts: [{ id: 'source', label: '参考内容', type: 'parsed' }],
    outputPorts: [
      { id: 'style', label: '风格', type: 'style' },
      { id: 'characters', label: '人物', type: 'characters' },
      { id: 'background', label: '背景', type: 'background' },
      { id: 'map', label: '地图', type: 'map' },
      { id: 'worldview', label: '世界观', type: 'worldview' },
      { id: 'timeline', label: '时间线', type: 'timeline' },
      { id: 'plot', label: '情节', type: 'plot' },
      { id: 'settings', label: '设定', type: 'settings' }
    ]
  },
  attribute: {
    label: '属性', icon: '📋', color: 'blue', desc: '选择并连接',
    inputPorts: [{ id: 'data', label: '数据', type: 'attribute_data' }],
    outputPorts: [{ id: 'value', label: '值', type: 'attribute_data' }]
  },
  project: {
    label: '小说项目', icon: '📖', color: 'rose', desc: '汇总所有输入',
    inputPorts: [
      { id: 'style', label: '风格', type: 'style' },
      { id: 'characters', label: '人物', type: 'characters' },
      { id: 'background', label: '背景', type: 'background' },
      { id: 'map', label: '地图', type: 'map' },
      { id: 'worldview', label: '世界观', type: 'worldview' },
      { id: 'timeline', label: '时间线', type: 'timeline' },
      { id: 'plot', label: '情节', type: 'plot' },
      { id: 'settings', label: '设定', type: 'settings' }
    ],
    outputPorts: [{ id: 'data', label: '项目数据', type: 'project_data' }]
  },
  generate: {
    label: '生成', icon: '⚡', color: 'amber', desc: '生成大纲/时间线等',
    inputPorts: [{ id: 'source', label: '来源', type: 'project_data' }],
    outputPorts: [{ id: 'result', label: '结果', type: 'generated' }]
  },
  chapter: {
    label: '章节', icon: '📝', color: 'emerald', desc: '章节正文',
    inputPorts: [{ id: 'outline', label: '大纲', type: 'generated' }],
    outputPorts: [{ id: 'md', label: 'MD 文件', type: 'chapter_file' }]
  },
  output: {
    label: '输出', icon: '📄', color: 'green', desc: '保存的文件',
    inputPorts: [{ id: 'file', label: '文件', type: 'chapter_file' }],
    outputPorts: []
  }
};

// Port compatibility
export const PORT_COMPAT: Record<string, string[]> = {
  'parsed': ['parsed'],
  'style': ['style'],
  'characters': ['characters'],
  'background': ['background'],
  'map': ['map'],
  'worldview': ['worldview'],
  'timeline': ['timeline'],
  'plot': ['plot'],
  'settings': ['settings'],
  'attribute_data': ['attribute_data', 'style', 'characters', 'background', 'map', 'worldview', 'timeline', 'plot', 'settings'],
  'project_data': ['project_data'],
  'generated': ['generated'],
  'chapter_file': ['chapter_file'],
};
