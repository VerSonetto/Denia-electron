import 'package:denia_mobile/core/format.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('formatTokens', () {
    test('keeps counts below a thousand verbatim', () {
      expect(formatTokens(0), '0');
      expect(formatTokens(250), '250');
      expect(formatTokens(999), '999');
    });

    test('scales thousands without inflating the mantissa', () {
      expect(formatTokens(1000), '1k');
      expect(formatTokens(1200), '1.2k');
      expect(formatTokens(3200), '3.2k');
      expect(formatTokens(10380), '10.4k');
      expect(formatTokens(128000), '128k');
      expect(formatTokens(512000), '512k');
      expect(formatTokens(999499), '999k');
      expect(formatTokens(999999), '1M');
    });

    test('scales millions without inflating the mantissa', () {
      expect(formatTokens(1000000), '1M');
      expect(formatTokens(1048576), '1M');
      expect(formatTokens(1500000), '1.5M');
      expect(formatTokens(10000000), '10M');
    });
  });
}
