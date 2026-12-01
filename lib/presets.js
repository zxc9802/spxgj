/**
 * 口播形式（只用提示词控制动作，不上传参考视频）
 * preview / poster 只用于界面卡片上的效果示意
 */
export const TALK_STYLES = {
  walk: {
    id: 'walk',
    name: '走动口播',
    desc: '边走边说，身体自然摆动，镜头稳定跟随',
    preview: '/presets/walk.mp4',
    poster: '/presets/walk.jpg',
    defaultScene: '阳光明媚的户外，例如海边或度假小区',
  },
  sit: {
    id: 'sit',
    name: '坐姿口播',
    desc: '坐着讲解，身体基本不动，机位固定',
    preview: '/presets/sit.mp4',
    poster: '/presets/sit.jpg',
    defaultScene: '整洁雅致的室内，背景简洁有质感',
  },
};

export const DEFAULT_STYLE = 'walk';

export function publicStyles() {
  return Object.values(TALK_STYLES);
}
