const COLORS = {
  pink: {page: '#fa70ab', watch: 0xff55aa},
  orchid: {page: '#dd6adc', watch: 0xff55ff},
  violet: {page: '#a25bff', watch: 0xaa55ff},
  blue: {page: '#4778ff', watch: 0x55aaff},
  cyan: {page: '#00b1ff', watch: 0x00aaff},
  teal: {page: '#04bb9f', watch: 0x00aaaa},
  lime: {page: '#af0', watch: 0xaaff00},
  yellow: {page: '#ffcc38', watch: 0xffff00},
  coral: {page: '#ff8066', watch: 0xff5555}
};

module.exports = name => COLORS[name] || COLORS.lime;
