// 画面を消している間も位置を受け取り続けるための、iOS 17 からの仕組み（設計書 3.4）。中身は BackgroundLocationSessionModule.swift
import { requireNativeModule, type EventSubscription } from 'expo-modules-core';

/** iOS が「止める・止めない」を判断した理由（iOS 18 から）。true の項目があると、位置の受け取りが止められる */
export type BackgroundLocationSessionDiagnostic = {
  authorizationDenied: boolean;
  authorizationDeniedGlobally: boolean;
  authorizationRestricted: boolean;
  insufficientlyInUse: boolean;
  serviceSessionRequired: boolean;
  authorizationRequestInProgress: boolean;
};

type BackgroundLocationSessionNativeModule = {
  start(): Promise<'started' | 'already' | 'unavailable'>;
  stop(): Promise<boolean>;
  addListener(
    eventName: 'onDiagnostic',
    listener: (diagnostic: BackgroundLocationSessionDiagnostic) => void,
  ): EventSubscription;
};

const native = requireNativeModule<BackgroundLocationSessionNativeModule>(
  'BackgroundLocationSession',
);

/**
 * 始める。新しく始められるのはアプリが前に出ているときだけ。
 * 裏で起こし直されたときは、すぐに呼ぶと前のを続けられる
 */
export function startBackgroundLocationSession(): Promise<'started' | 'already' | 'unavailable'> {
  return native.start();
}

/** 終える。終えたら true（始めていなかったら false） */
export function stopBackgroundLocationSession(): Promise<boolean> {
  return native.stop();
}

export function addBackgroundLocationSessionListener(
  listener: (diagnostic: BackgroundLocationSessionDiagnostic) => void,
): EventSubscription {
  return native.addListener('onDiagnostic', listener);
}
