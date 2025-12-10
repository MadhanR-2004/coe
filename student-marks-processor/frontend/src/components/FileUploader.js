import React, { useCallback } from 'react';
import { useDropzone } from 'react-dropzone';
import { Upload, FileText, Image as ImageIcon, Loader } from 'lucide-react';

const FileUploader = ({ onFileSelect, loading = false, accept = '', maxSize = 10 }) => {
  const onDrop = useCallback((acceptedFiles) => {
    if (acceptedFiles && acceptedFiles.length > 0) {
      onFileSelect(acceptedFiles[0]);
    }
  }, [onFileSelect]);

  const getAcceptConfig = () => {
    if (accept === '.pdf') {
      return { 'application/pdf': ['.pdf'] };
    }
    return {
      'application/pdf': ['.pdf'],
      'image/*': ['.png', '.jpg', '.jpeg']
    };
  };

  const { getRootProps, getInputProps, isDragActive, rejectedFiles } = useDropzone({
    onDrop,
    accept: getAcceptConfig(),
    multiple: false,
    maxSize: maxSize * 1024 * 1024, // Convert MB to bytes
    disabled: loading
  });

  const getFileTypeIcon = () => {
    if (accept === '.pdf') {
      return <FileText className="w-12 h-12 text-gray-400" />;
    }
    return <ImageIcon className="w-12 h-12 text-gray-400" />;
  };

  return (
    <div className="space-y-4">
      <div
        {...getRootProps()}
        className={`border-2 border-dashed rounded-lg p-8 text-center cursor-pointer transition-colors ${
          isDragActive
            ? 'border-indigo-500 bg-indigo-50'
            : loading
            ? 'border-gray-200 bg-gray-50 cursor-not-allowed'
            : 'border-gray-300 hover:border-indigo-400 hover:bg-gray-50'
        }`}
      >
        <input {...getInputProps()} />
        
        <div className="flex flex-col items-center">
          {loading ? (
            <Loader className="w-12 h-12 text-indigo-500 animate-spin" />
          ) : (
            getFileTypeIcon()
          )}
          
          <div className="mt-4">
            {loading ? (
              <p className="text-sm text-gray-600">Processing file...</p>
            ) : isDragActive ? (
              <p className="text-sm text-indigo-600">Drop the file here...</p>
            ) : (
              <div>
                <p className="text-sm text-gray-600">
                  <span className="font-medium text-indigo-600">Click to upload</span> or drag and drop
                </p>
                <p className="text-xs text-gray-500 mt-1">
                  {accept === '.pdf' ? 'PDF files only' : 'PDF, PNG, JPG, JPEG files'} (max {maxSize}MB)
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {rejectedFiles && rejectedFiles.length > 0 && (
        <div className="bg-red-50 border border-red-200 rounded-md p-3">
          <p className="text-sm text-red-700">
            File rejected: {rejectedFiles[0]?.errors?.[0]?.message || 'Unknown error'}
          </p>
        </div>
      )}
    </div>
  );
};

export default FileUploader;
