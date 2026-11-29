// 出典とライセンスの画面（Issue #12）。目的地を決める画面から開く
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { DATA_CREDITS, SOFTWARE_CREDITS, type Credit } from '../credits';

export function AboutScreen({ onClose }: { onClose: () => void }) {
  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <Text style={styles.title}>出典とライセンス</Text>
        <Pressable accessibilityRole="button" onPress={onClose} style={styles.closeButton}>
          <Text style={styles.closeText}>閉じる</Text>
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.section}>データ</Text>
        {DATA_CREDITS.map((credit) => (
          <CreditBlock key={credit.title} credit={credit} />
        ))}
        <Text style={styles.section}>ソフトウェア</Text>
        {SOFTWARE_CREDITS.map((credit) => (
          <CreditBlock key={credit.title} credit={credit} />
        ))}
      </ScrollView>
    </View>
  );
}

function CreditBlock({ credit }: { credit: Credit }) {
  return (
    <View style={styles.block}>
      <Text style={styles.blockTitle}>{credit.title}</Text>
      {credit.lines.map((line) => (
        <Text key={line} style={styles.line} selectable>
          {line}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#ffffff', paddingTop: 56 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  title: { fontSize: 20, fontWeight: '700', color: '#2C2C2A' },
  closeButton: {
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: '#B4B2A9',
  },
  closeText: { fontSize: 15, fontWeight: '600', color: '#2C2C2A' },
  content: { paddingHorizontal: 16, paddingBottom: 48, gap: 12 },
  section: { fontSize: 13, fontWeight: '700', color: '#5F5E5A', marginTop: 12 },
  block: { gap: 2 },
  blockTitle: { fontSize: 16, fontWeight: '600', color: '#2C2C2A' },
  line: { fontSize: 14, color: '#5F5E5A' },
});
