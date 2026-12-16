import { HelpCircle } from 'lucide-react';
import { showHelp, type HelpTopicId } from '../../lib/helpTopics';

/**
 * The small "?" next to a feature: opens a dialog that explains how to use it (lib/helpTopics).
 * Its own button, never nested inside another button; the click does not reach the parent
 * (so it does not also open or close an accordion). Its name is generic on purpose: the feature
 * name stays unique to the feature's own control; the dialog it opens names the feature.
 */
export function HelpMark({ topic, className = '' }: { topic: HelpTopicId; className?: string }) {
  return (
    <button
      type="button"
      data-testid={`help-mark-${topic}`}
      aria-label="How to use this"
      title="How to use this"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void showHelp(topic);
      }}
      className={`inline-flex items-center justify-center shrink-0 w-5 h-5 rounded-full text-indigo-500 hover:text-white hover:bg-indigo-600 dark:text-indigo-400 dark:hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 transition-colors ${className}`}
    >
      <HelpCircle className="w-4 h-4" aria-hidden="true" />
    </button>
  );
}

export default HelpMark;
