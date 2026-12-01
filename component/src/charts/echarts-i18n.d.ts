// ECharts ships its locale packs without types (#2483).
declare module "echarts/i18n/*-obj" {
  const pack: object;
  export default pack;
}
