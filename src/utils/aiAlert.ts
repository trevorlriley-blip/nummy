import { Alert } from 'react-native';
import { AiFailure } from './aiFetch';

/**
 * Shows an AI failure as an alert: what happened, what to do next, and a Try again button
 * (except when she's signed out, where retrying can't help).
 */
export function alertAiFailure(failure: Pick<AiFailure, 'title' | 'message' | 'reason'>, onRetry?: () => void) {
  if (!onRetry || failure.reason === 'signed-out') {
    Alert.alert(failure.title, failure.message);
    return;
  }
  Alert.alert(failure.title, failure.message, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Try again', onPress: onRetry },
  ]);
}
