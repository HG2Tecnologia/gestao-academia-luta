import 'dart:convert';
import 'package:crypto/crypto.dart';

// UUID v5 (namespace + nome, RFC 4122) determinístico a partir do academiaId
// — gera sempre o MESMO token pra mesma academia, sem precisar guardar nem
// consultar nada antes da compra. Serve pra Apple/Google ecoarem esse token
// de volta no aviso de assinatura nova (appAccountToken/obfuscatedAccountId),
// permitindo o servidor achar a academia mesmo quando a chamada do app pro
// backend (ativarAssinaturaIOS/Android) nunca chega a completar — caso real
// que motivou isso: compra confirmada na loja que nunca foi vinculada à
// academia (Cleilton/Muay Thai Emanuel, dez/2026).
//
// Precisa gerar o MESMO valor aqui e em functions/iap-functions.js — mesmo
// namespace, mesmo algoritmo. Não reutilizar esse namespace pra outra coisa.
const _namespaceAppAccountToken = '90379d26-ebbc-4129-b070-8d69d0fac434';

String academiaAppAccountToken(String academiaId) =>
    _uuidV5(_namespaceAppAccountToken, academiaId);

List<int> _hexToBytes(String hex) {
  final bytes = <int>[];
  for (var i = 0; i < hex.length; i += 2) {
    bytes.add(int.parse(hex.substring(i, i + 2), radix: 16));
  }
  return bytes;
}

String _uuidV5(String namespace, String name) {
  final nsBytes = _hexToBytes(namespace.replaceAll('-', ''));
  final nameBytes = utf8.encode(name);
  final hash = sha1.convert([...nsBytes, ...nameBytes]).bytes;
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  final hex = hash
      .sublist(0, 16)
      .map((b) => b.toRadixString(16).padLeft(2, '0'))
      .join();
  return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20, 32)}';
}
