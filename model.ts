/** All ranges use UTF-16 offsets into an immutable editor document, half open. */
export interface Cell {
  row: number;
  col: number;
}
export interface Span {
  from: number;
  to: number;
}
export type Kind =
  | 'bold'
  | 'italic'
  | 'strike'
  | 'highlight'
  | 'underline'
  | 'code'
  | 'link'
  | 'wiki'
  | 'url'
  | 'image'
  | 'embed'
  | 'math'
  | 'mathBlock'
  | 'fence'
  | 'heading'
  | 'quote'
  | 'callout'
  | 'list'
  | 'task'
  | 'rule'
  | 'table'
  | 'foot'
  | 'footDef'
  | 'footInline'
  | 'comment'
  | 'tag'
  | 'blockId'
  | 'frontmatter'
  | 'html'
  | 'escape';
export interface Token extends Span {
  kind: Kind;
  /** Body or label, excluding outer delimiters and metadata. */
  start: number;
  end: number;
  /** Ranges hidden when not using a full widget. */
  hide: Span[];
  target?: string;
  title?: string;
  color?: string;
  lang?: string;
  size?: string;
  level?: number;
  mark?: string;
}
export interface Edit extends Span {
  insert: string;
}
export const looks: Kind[] = ['bold', 'italic', 'strike', 'highlight', 'underline', 'code'];
export const blocks: Kind[] = [
  'heading',
  'quote',
  'callout',
  'list',
  'task',
  'rule',
  'table',
  'fence',
  'mathBlock',
  'footDef',
  'frontmatter',
];
export const names: Record<Kind, string> = {
  bold: '粗体',
  italic: '斜体',
  strike: '删除线',
  highlight: '高亮',
  underline: '下划线',
  code: '行内代码',
  link: '链接',
  wiki: '双链',
  url: '网址',
  image: '图片',
  embed: '嵌入',
  math: '行内公式',
  mathBlock: '独立公式',
  fence: '代码块',
  heading: '标题',
  quote: '引用',
  callout: '提示框',
  list: '列表',
  task: '任务',
  rule: '分隔线',
  table: '表格',
  foot: '脚注',
  footDef: '脚注释义',
  footInline: '行内脚注',
  comment: '注释',
  tag: '标签',
  blockId: '块 ID',
  frontmatter: '属性',
  html: 'HTML',
  escape: '转义',
};
