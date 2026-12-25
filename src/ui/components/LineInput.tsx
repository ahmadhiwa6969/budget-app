import React from 'react';
import { Platform, TextInput, type TextInputProps } from 'react-native';

/** As a plain field shows them. One at an end is only the Enter key, or what came along with a copied line. */
const oneLine = (text: string) => text.replace(/^[\r\n]+|[\r\n]+$/g, '').replace(/[\r\n]+/g, ' ');

/**
 * A field for one line of text that isn't left-aligned. Android takes such a field for one that scrolls sideways, and then keeps a
 * finger that starts on it: the form around it doesn't scroll. A `multiline` one doesn't; long text wraps. Otherwise it acts as a
 * plain field: Enter closes the keyboard, and there are no line breaks.
 */
export function LineInput(props: Omit<TextInputProps, 'multiline' | 'submitBehavior'>) {
  if (Platform.OS !== 'android') return <TextInput {...props} />;
  return (
    <TextInput
      {...props}
      multiline
      submitBehavior="blurAndSubmit"
      value={props.value && oneLine(props.value)}
      onChangeText={(text) => props.onChangeText?.(oneLine(text))}
    />
  );
}
