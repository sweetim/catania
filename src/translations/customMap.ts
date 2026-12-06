import type { TranslationCatalog } from "../i18n";

export const customMapTranslations = {
  "Custom World": "カスタム世界",
  "Customize": "カスタマイズ",
  "Customize the map": "マップをカスタマイズ",
  "Tiles": "タイル",
  "Options": "オプション",
  "Done": "完了",
  "Tiles left to assign": "未割り当てのタイル",
  "{count} tile left to assign.": "あと{count}枚のタイルを割り振ってください。",
  "{count} tiles left to assign.": "あと{count}枚のタイルを割り振ってください。",
  "All 42 tiles assigned.": "42枚すべてのタイルを割り振りました。",
  "Add at least {count} land tiles.": "陸地タイルをあと{count}枚以上追加してください。",
  "Increase {terrain} tiles": "{terrain}タイルを1枚増やす",
  "Decrease {terrain} tiles": "{terrain}タイルを1枚減らす",
  "Fog hides the whole map until discovered.": "霧をオンにすると、発見されるまでマップ全体が隠されます。",
  "Sabotage": "破壊工作",
  "Spends 1 of each resource to destroy an opponent's piece or reduce a city.": "各資源1枚ずつで、相手の街道・船・開拓地を1つ破壊、または都市を開拓地に格下げします。",
  "Tornado": "竜巻",
  "Moves to a random adjacent hex on every 7 and wrecks the hex it lands on.": "7が出るたびに隣接するランダムなタイルへ1つ移動し、着地したタイルを破壊します。",
  "Reveal tornado location": "竜巻の位置を表示",
  "Shows the tornado over fog hexes without revealing their terrain. Requires Fog and Tornado.": "霧のタイルの地形を公開せずに、竜巻の位置だけを表示します（霧と竜巻の両方が必要です）。",
} satisfies TranslationCatalog;
