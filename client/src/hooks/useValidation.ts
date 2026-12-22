import { useState, useCallback } from 'react';
import { validators, type ValidatorFn } from '@/utils/validation';

export type ValidationSchema = Record<string, string | ValidatorFn>;

/**
 * Custom hook for instant form validation
 */
export const useValidation = (
  _initialState: Record<string, unknown> = {},
  validationSchema: ValidationSchema = {},
) => {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});

  /**
   * Validate a single field
   */
  const validateField = useCallback(
    (name: string, value: unknown): boolean => {
      let validator = validationSchema[name];

      // If schema maps to a known validator string key (e.g. 'email'), use that
      if (typeof validator === 'string' && validators[validator]) {
        validator = validators[validator];
      }

      if (!validator && validators[name]) {
        validator = validators[name];
      }

      if (typeof validator === 'function') {
        const isValid = validator(value);

        setErrors((prev) => {
          const newErrors = { ...prev };
          if (!isValid) {
            let message = 'Invalid value';
            if (name.includes('email')) message = 'Invalid email address';
            if (name.includes('phone') || name.includes('mobile'))
              message = 'Invalid phone number (10 digits)';
            if (name.includes('pan')) message = 'Invalid PAN format';
            if (name.includes('aadhar')) message = 'Invalid Aadhar (12 digits)';
            if (name.includes('zip') || name.includes('pin')) message = 'Invalid Zip Code';

            newErrors[name] = message;
          } else {
            delete newErrors[name];
          }
          return newErrors;
        });
        return isValid;
      }
      return true;
    },
    [validationSchema],
  );

  /**
   * Handle onBlur event for instant validation feedback
   */
  const handleBlur = (name: string, value: unknown) => {
    setTouched((prev) => ({ ...prev, [name]: true }));
    validateField(name, value);
  };

  /**
   * Return helper to get error message
   */
  const getError = (name: string): string | undefined => errors[name];

  return {
    errors,
    touched,
    validateField,
    handleBlur,
    getError,
    setErrors,
  };
};
