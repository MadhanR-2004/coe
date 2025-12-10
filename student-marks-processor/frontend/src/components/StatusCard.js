import React from 'react';

const StatusCard = ({ title, status, icon: Icon }) => {
  const getStatusColor = () => {
    switch (status) {
      case 'online':
      case 'connected':
        return 'text-green-600 bg-green-100';
      case 'offline':
      case 'disconnected':
        return 'text-red-600 bg-red-100';
      default:
        return 'text-gray-600 bg-gray-100';
    }
  };

  return (
    <div className="flex items-center space-x-2 px-3 py-2 rounded-lg bg-white border">
      <Icon className={`w-4 h-4 ${getStatusColor()}`} />
      <div>
        <div className="text-xs text-gray-500">{title}</div>
        <div className={`text-sm font-medium capitalize ${getStatusColor()}`}>
          {status}
        </div>
      </div>
    </div>
  );
};

export default StatusCard;
